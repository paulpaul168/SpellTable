"""
Tavern simulation logic: state, catalog, purchases, tenday settlement, ledger.

Database logic lives here; ``app/routes/campaign_tavern.py`` keeps the HTTP
concerns (parsing, auth, campaign access, status codes). Domain errors are
raised as exceptions; the routes map them to status codes
(``TavernValidationError`` -> 400, ``TavernNotFoundError`` -> 404).
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from loguru import logger
from pydantic import TypeAdapter, ValidationError
from sqlalchemy.orm import Session

from ..core.constants import MAPS_DIR
from ..core.tavern_business_table import (
    business_table_preview_payload,
    resolve_business_table_with_manual_sum,
)
from ..core.tavern_rules import (
    VALID_TAVERN_CONDITIONS,
    aggregate_effects,
    business_check_total,
    multipliers_for_condition,
    normalize_condition,
    settle_tenday_net,
    tenday_index_for_day,
)
from ..models.campaign import Campaign
from ..models.campaign_tavern import (
    CampaignTavernState,
    TavernActiveEffectsSummary,
    TavernBundleResponse,
    TavernBusinessPreviewResponse,
    TavernCatalogEntry,
    TavernCatalogExportResponse,
    TavernCatalogImportBody,
    TavernCatalogImportResult,
    TavernEffect,
    TavernInstanceStatus,
    TavernLedgerEntry,
    TavernLedgerEntryPatch,
    TavernLedgerEntryResponse,
    TavernLedgerManualBody,
    TavernOptionDefinition,
    TavernOptionDefinitionCreate,
    TavernOptionDefinitionResponse,
    TavernOptionDefinitionUpdate,
    TavernOptionInstance,
    TavernOptionInstanceCreate,
    TavernOptionInstancePatch,
    TavernOptionInstanceResponse,
    TavernSettlePreview,
    TavernSettleTendayBody,
    TavernSettleTendayResult,
    TavernStateResponse,
    TavernStateUpdate,
)
from . import comfyui

_effect_adapter = TypeAdapter(TavernEffect)


class TavernValidationError(ValueError):
    """Invalid tavern input, or an operation the service refuses."""


class TavernNotFoundError(LookupError):
    """A tavern definition, instance, or ledger entry does not exist."""


class TavernConflictError(RuntimeError):
    """The tenday already has a settlement; ``force`` would override it."""


def _tenday_already_settled(
    db: Session, campaign_id: int, tenday_index: int, days_per_tenday: int
) -> bool:
    """True when an applied tenday settlement exists for this tenday.

    Detection is marker-based (no schema change): settlements written by
    this code carry ``tenday_settlement``; legacy rows fall back to
    "has a settlement payload and is neither manual nor a purchase".
    """
    start_day = tenday_index * days_per_tenday
    end_day = start_day + days_per_tenday - 1
    entries = (
        db.query(TavernLedgerEntry)
        .filter(
            TavernLedgerEntry.campaign_id == campaign_id,
            TavernLedgerEntry.settled_day.between(start_day, end_day),
        )
        .all()
    )
    for entry in entries:
        payload = entry.payload_json if isinstance(entry.payload_json, dict) else {}
        if payload.get("tenday_settlement"):
            return True
        if (
            "settlement" in payload
            and not payload.get("manual_entry")
            and not payload.get("purchase")
        ):
            return True
    return False


def _validate_effect_json(ej: Any) -> None:
    """Reject unknown or malformed effects on write.

    Reads stay lenient (``tavern_rules.effect_from_json``) so legacy rows
    with odd payloads keep working; only new writes are held to the schema.
    """
    if ej is None:
        return
    items: list[Any] = ej if isinstance(ej, list) else [ej]
    for item in items:
        try:
            _effect_adapter.validate_python(item)
        except ValidationError as e:
            first = e.errors()[0]
            loc = ".".join(str(part) for part in first["loc"]) or "effect"
            raise TavernValidationError(
                f"Invalid effect_json ({loc}: {first['msg']})"
            ) from e


def get_campaign(db: Session, campaign_id: int) -> Campaign | None:
    """Return the campaign row, or None when it does not exist."""
    return db.query(Campaign).filter(Campaign.id == campaign_id).first()


def get_or_create_state(db: Session, campaign_id: int) -> CampaignTavernState:
    """Return the campaign's tavern state row, creating it on first access."""
    row = (
        db.query(CampaignTavernState)
        .filter(CampaignTavernState.campaign_id == campaign_id)
        .first()
    )
    if row:
        return row
    row = CampaignTavernState(campaign_id=campaign_id)
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


def promote_instances(db: Session, campaign_id: int, current_day: int) -> None:
    """Activate purchases whose setup period has elapsed by current_day."""
    pending = (
        db.query(TavernOptionInstance)
        .filter(
            TavernOptionInstance.campaign_id == campaign_id,
            TavernOptionInstance.status == TavernInstanceStatus.PENDING_SETUP,
            TavernOptionInstance.activates_on_day <= current_day,
        )
        .all()
    )
    for inst in pending:
        inst.status = TavernInstanceStatus.ACTIVE
    if pending:
        db.commit()


def active_instance_effects(db: Session, campaign_id: int) -> dict[str, Any]:
    """Aggregate the effect_json of all active option instances."""
    rows: list[Any] = (
        db.query(TavernOptionDefinition.effect_json)
        .join(
            TavernOptionInstance,
            TavernOptionInstance.definition_id == TavernOptionDefinition.id,
        )
        .filter(
            TavernOptionInstance.campaign_id == campaign_id,
            TavernOptionInstance.status == TavernInstanceStatus.ACTIVE,
        )
        .all()
    )
    effects: list[dict[str, Any] | list[Any] | None] = [
        ej if isinstance(ej, dict) or isinstance(ej, list) else None for (ej,) in rows
    ]
    return aggregate_effects(effects)


def build_bundle(
    db: Session, campaign_id: int, state: CampaignTavernState | None = None
) -> TavernBundleResponse:
    """Full tavern snapshot: state, definitions, instances, effects, ledger."""
    if state is None:
        state = get_or_create_state(db, campaign_id)
    definitions = (
        db.query(TavernOptionDefinition)
        .filter(TavernOptionDefinition.campaign_id == campaign_id)
        .order_by(
            TavernOptionDefinition.sort_order,
            TavernOptionDefinition.id,
        )
        .all()
    )
    instances = (
        db.query(TavernOptionInstance)
        .filter(TavernOptionInstance.campaign_id == campaign_id)
        .order_by(TavernOptionInstance.id.desc())
        .all()
    )
    effect_by_id = {d.id: d.effect_json for d in definitions}
    effects: list[Any] = [
        effect_by_id.get(i.definition_id)
        for i in instances
        if i.status == TavernInstanceStatus.ACTIVE
    ]
    ae = aggregate_effects(effects)
    pm, lm = multipliers_for_condition(state.condition)
    ledger_rows = (
        db.query(TavernLedgerEntry)
        .filter(TavernLedgerEntry.campaign_id == campaign_id)
        .order_by(TavernLedgerEntry.id.desc())
        .limit(50)
        .all()
    )
    return TavernBundleResponse(
        state=TavernStateResponse.model_validate(state),
        definitions=[
            TavernOptionDefinitionResponse.model_validate(d) for d in definitions
        ],
        instances=[TavernOptionInstanceResponse.model_validate(i) for i in instances],
        active_effects=TavernActiveEffectsSummary(**ae),
        multipliers={"profit": pm, "loss": lm},
        tenday_index=tenday_index_for_day(state.current_day, state.days_per_tenday),
        ledger=[
            TavernLedgerEntryResponse.model_validate(e) for e in reversed(ledger_rows)
        ],
    )


def definition_to_catalog_entry(d: TavernOptionDefinition) -> TavernCatalogEntry:
    """Convert a stored definition into its portable catalog form."""
    return TavernCatalogEntry(
        name=d.name,
        description=d.description,
        purchase_cost_gp=d.purchase_cost_gp,
        setup_days=d.setup_days,
        effect_json=d.effect_json,
        sort_order=d.sort_order,
        is_archived=d.is_archived,
        group=None,
    )


def preview_business_table(
    db: Session, campaign_id: int, d100_roll: int
) -> TavernBusinessPreviewResponse:
    """Resolve a d100 roll against the business table for the current state."""
    state = get_or_create_state(db, campaign_id)
    ae = active_instance_effects(db, campaign_id)
    check_total = business_check_total(
        d100_roll,
        state.valuation,
        state.situational_business_bonus,
        ae["valuation_bonus"],
        ae["business_roll_bonus"],
    )
    if check_total is None:
        raise TavernValidationError("Could not compute business check total")
    modifier_breakdown: dict[str, int] = {
        "d100": d100_roll,
        "valuation": state.valuation,
        "valuation_bonus_upgrades": ae["valuation_bonus"],
        "situational_bonus": state.situational_business_bonus,
        "roll_bonus_upgrades": ae["business_roll_bonus"],
    }
    payload = business_table_preview_payload(
        d100_roll=d100_roll,
        check_total=check_total,
        modifier_breakdown=modifier_breakdown,
    )
    return TavernBusinessPreviewResponse(**payload)


def export_catalog(
    db: Session, campaign_id: int, catalog_name: str | None
) -> TavernCatalogExportResponse:
    """Export the campaign's option definitions as a portable catalog."""
    definitions = (
        db.query(TavernOptionDefinition)
        .filter(TavernOptionDefinition.campaign_id == campaign_id)
        .order_by(TavernOptionDefinition.sort_order, TavernOptionDefinition.id)
        .all()
    )
    return TavernCatalogExportResponse(
        catalog_name=catalog_name,
        definitions=[definition_to_catalog_entry(d) for d in definitions],
    )


def import_catalog(
    db: Session, campaign_id: int, body: TavernCatalogImportBody
) -> TavernCatalogImportResult:
    """Import catalog entries (append skips existing names; replace_all wipes)."""
    state = get_or_create_state(db, campaign_id)

    def normalize_effect(
        ej: dict[str, Any] | list[Any] | None,
    ) -> dict[str, Any] | list[Any] | None:
        if ej is None:
            return None
        if isinstance(ej, dict):
            return ej
        if isinstance(ej, list):
            cleaned: list[dict[str, Any]] = []
            for item in ej:
                if isinstance(item, dict):
                    cleaned.append(item)
            return cleaned or None
        raise TavernValidationError(
            "effect_json must be an object, array of objects, or null"
        )

    if body.mode == "replace_all":
        db.query(TavernOptionInstance).filter(
            TavernOptionInstance.campaign_id == campaign_id
        ).delete()
        db.query(TavernOptionDefinition).filter(
            TavernOptionDefinition.campaign_id == campaign_id
        ).delete()
        db.commit()

    existing: set[str] = set()
    if body.mode == "append":
        name_rows: list[tuple[str]] = (
            db.query(TavernOptionDefinition.name)
            .filter(TavernOptionDefinition.campaign_id == campaign_id)
            .all()
        )
        for (nm,) in name_rows:
            existing.add(nm.strip())

    added = 0
    skipped = 0
    for entry in body.definitions:
        name = entry.name.strip()
        if not name:
            continue
        if body.mode == "append" and name in existing:
            skipped += 1
            continue
        _validate_effect_json(entry.effect_json)
        db.add(
            TavernOptionDefinition(
                campaign_id=campaign_id,
                name=name,
                description=entry.description,
                purchase_cost_gp=entry.purchase_cost_gp,
                setup_days=entry.setup_days,
                effect_json=normalize_effect(entry.effect_json),
                sort_order=entry.sort_order,
                is_archived=entry.is_archived,
            )
        )
        existing.add(name)
        added += 1
    db.commit()
    logger.info(
        "Tavern catalog import campaign_id={} mode={} added={} skipped={}",
        campaign_id,
        body.mode,
        added,
        skipped,
    )
    return TavernCatalogImportResult(
        bundle=build_bundle(db, campaign_id, state=state),
        added=added,
        skipped=skipped,
    )


def update_state(
    db: Session, campaign_id: int, body: TavernStateUpdate
) -> TavernBundleResponse:
    """Apply a partial state update; the condition must be a known value."""
    state = get_or_create_state(db, campaign_id)
    data: dict[str, Any] = body.model_dump(exclude_unset=True)
    if "condition" in data and data["condition"] is not None:
        c = normalize_condition(data["condition"])
        if c not in VALID_TAVERN_CONDITIONS:
            raise TavernValidationError(
                f"Invalid condition. Use one of: {sorted(VALID_TAVERN_CONDITIONS)}"
            )
        data["condition"] = c
    for key, val in data.items():
        setattr(state, key, val)
    db.commit()
    promote_instances(db, campaign_id, state.current_day)
    return build_bundle(db, campaign_id, state=state)


def reset_simulation(db: Session, campaign_id: int) -> TavernBundleResponse:
    """Reset simulation progress: default state, remove all purchases and ledger lines.

    Catalog definitions are kept.
    """
    state = get_or_create_state(db, campaign_id)
    state.current_day = 0
    state.valuation = 0
    state.condition = "modest"
    state.situational_business_bonus = 0
    state.treasury_gp = 0
    state.days_per_tenday = 10
    db.query(TavernOptionInstance).filter(
        TavernOptionInstance.campaign_id == campaign_id
    ).delete()
    db.query(TavernLedgerEntry).filter(
        TavernLedgerEntry.campaign_id == campaign_id
    ).delete()
    db.commit()
    return build_bundle(db, campaign_id, state=state)


def advance_days(db: Session, campaign_id: int, days: int) -> TavernBundleResponse:
    """Advance the simulation calendar and promote ready purchases."""
    state = get_or_create_state(db, campaign_id)
    state.current_day += days
    db.commit()
    promote_instances(db, campaign_id, state.current_day)
    return build_bundle(db, campaign_id, state=state)


def create_definition(
    db: Session, campaign_id: int, body: TavernOptionDefinitionCreate
) -> TavernBundleResponse:
    """Add a new option definition to the campaign catalog."""
    _validate_effect_json(body.effect_json)
    state = get_or_create_state(db, campaign_id)
    row = TavernOptionDefinition(
        campaign_id=campaign_id,
        name=body.name.strip(),
        description=body.description,
        purchase_cost_gp=body.purchase_cost_gp,
        setup_days=body.setup_days,
        effect_json=body.effect_json,
        sort_order=body.sort_order,
    )
    db.add(row)
    db.commit()
    return build_bundle(db, campaign_id, state=state)


def update_definition(
    db: Session,
    campaign_id: int,
    definition_id: int,
    body: TavernOptionDefinitionUpdate,
) -> TavernBundleResponse:
    """Apply a partial update to a catalog definition."""
    row = (
        db.query(TavernOptionDefinition)
        .filter(
            TavernOptionDefinition.id == definition_id,
            TavernOptionDefinition.campaign_id == campaign_id,
        )
        .first()
    )
    if not row:
        raise TavernNotFoundError("Definition not found")
    data: dict[str, Any] = body.model_dump(exclude_unset=True)
    if "effect_json" in data:
        _validate_effect_json(data["effect_json"])
    if "name" in data and data["name"] is not None:
        data["name"] = data["name"].strip()
    for key, val in data.items():
        setattr(row, key, val)
    db.commit()
    return build_bundle(db, campaign_id)


def create_instance(
    db: Session, campaign_id: int, body: TavernOptionInstanceCreate
) -> TavernBundleResponse:
    """Purchase a definition: pending until its setup days elapse.

    A positive purchase cost is charged to the treasury with an automatic
    ledger line; the treasury may go negative (DM tool, no credit blocking).
    """
    state = get_or_create_state(db, campaign_id)
    defn = (
        db.query(TavernOptionDefinition)
        .filter(
            TavernOptionDefinition.id == body.definition_id,
            TavernOptionDefinition.campaign_id == campaign_id,
        )
        .first()
    )
    if not defn:
        raise TavernNotFoundError("Definition not found")
    purchased = state.current_day
    activates = purchased + defn.setup_days
    st = (
        TavernInstanceStatus.ACTIVE
        if activates <= state.current_day
        else TavernInstanceStatus.PENDING_SETUP
    )
    inst = TavernOptionInstance(
        campaign_id=campaign_id,
        definition_id=defn.id,
        status=st,
        purchased_on_day=purchased,
        activates_on_day=activates,
    )
    db.add(inst)

    cost = defn.purchase_cost_gp or 0
    if cost > 0:
        state.treasury_gp -= cost
        db.add(
            TavernLedgerEntry(
                campaign_id=campaign_id,
                settled_day=purchased,
                payload_json={
                    "purchase": True,
                    "definition_id": defn.id,
                    "name": defn.name,
                    "cost_gp": cost,
                },
                net_change_gp=-cost,
            )
        )

    db.commit()
    promote_instances(db, campaign_id, state.current_day)
    return build_bundle(db, campaign_id, state=state)


def patch_instance(
    db: Session, campaign_id: int, instance_id: int, body: TavernOptionInstancePatch
) -> TavernBundleResponse:
    """Cancel a purchase; only the 'cancelled' status is supported in v1."""
    inst = (
        db.query(TavernOptionInstance)
        .filter(
            TavernOptionInstance.id == instance_id,
            TavernOptionInstance.campaign_id == campaign_id,
        )
        .first()
    )
    if not inst:
        raise TavernNotFoundError("Instance not found")
    if body.status is not None:
        if body.status != TavernInstanceStatus.CANCELLED:
            raise TavernValidationError("Only status 'cancelled' is supported")
        inst.status = TavernInstanceStatus.CANCELLED
    db.commit()
    return build_bundle(db, campaign_id)


def settle_tenday(
    db: Session, campaign_id: int, body: TavernSettleTendayBody
) -> TavernSettleTendayResult:
    """Settle one tenday: business table or manual gp, then apply to treasury."""
    state = get_or_create_state(db, campaign_id)
    ae = active_instance_effects(db, campaign_id)

    tenday_index = tenday_index_for_day(state.current_day, state.days_per_tenday)
    if (
        body.apply
        and not body.force
        and _tenday_already_settled(
            db, campaign_id, tenday_index, state.days_per_tenday
        )
    ):
        raise TavernConflictError(
            f"Tenday {tenday_index} is already settled; pass force=true to settle again"
        )

    check_total = business_check_total(
        body.d100_roll,
        state.valuation,
        state.situational_business_bonus,
        ae["valuation_bonus"],
        ae["business_roll_bonus"],
    )

    business_table_detail: dict[str, Any] | None = None
    if body.use_business_table:
        if body.d100_roll is None:
            raise TavernValidationError(
                "d100_roll (1–100) is required when use_business_table is true"
            )
        if check_total is None:
            raise TavernValidationError("Could not compute business check total")
        if body.effect_dice_sum is None:
            raise TavernValidationError(
                "effect_dice_sum is required when use_business_table (sum of Nd10, or 0 if break even)"
            )
        try:
            business_table_detail = resolve_business_table_with_manual_sum(
                check_total, body.effect_dice_sum
            )
        except ValueError as e:
            raise TavernValidationError(str(e)) from e
        raw_gp = int(business_table_detail["raw_table_gp"])
        is_profit = bool(business_table_detail["is_profit"])
    else:
        raw_gp = body.raw_table_gp
        is_profit = body.is_profit

    try:
        settlement = settle_tenday_net(
            raw_table_gp=raw_gp,
            is_profit=is_profit,
            condition=state.condition,
            fixed_income_gp_per_tenday=ae["fixed_income_gp_per_tenday"],
            recurring_cost_gp_per_tenday=ae["recurring_cost_gp_per_tenday"],
            manual_adjustment_gp=body.manual_adjustment_gp,
        )
    except ValueError as e:
        raise TavernValidationError(str(e)) from e

    preview: dict[str, Any] = {
        "settlement": settlement,
        "d100_roll": body.d100_roll,
        "business_check_total": check_total,
        "active_flags": ae["flags"],
        "tenday_settlement": True,
        "tenday_index": tenday_index,
    }
    if business_table_detail is not None:
        preview["business_table"] = business_table_detail
    ledger_entry: TavernLedgerEntryResponse | None = None
    treasury_after: int | None = None
    if body.apply:
        state.treasury_gp += settlement["net_change_gp"]
        entry = TavernLedgerEntry(
            campaign_id=campaign_id,
            settled_day=state.current_day,
            payload_json=preview,
            net_change_gp=settlement["net_change_gp"],
        )
        db.add(entry)
        db.commit()
        treasury_after = state.treasury_gp
        ledger_entry = TavernLedgerEntryResponse.model_validate(entry)
    return TavernSettleTendayResult(
        preview=TavernSettlePreview.model_validate(preview),
        treasury_gp_after=treasury_after,
        ledger_entry=ledger_entry,
    )


def add_ledger_entry(
    db: Session, campaign_id: int, body: TavernLedgerManualBody
) -> TavernBundleResponse:
    """Record a manual ledger line and adjust the treasury."""
    state = get_or_create_state(db, campaign_id)
    payload: dict[str, Any] = {
        "manual_entry": True,
        "note": body.note or "",
        "settlement": {"net_change_gp": body.net_change_gp, "manual": True},
    }
    state.treasury_gp += body.net_change_gp
    db.add(
        TavernLedgerEntry(
            campaign_id=campaign_id,
            settled_day=body.settled_day,
            payload_json=payload,
            net_change_gp=body.net_change_gp,
        )
    )
    db.commit()
    return build_bundle(db, campaign_id, state=state)


def patch_ledger_entry(
    db: Session, campaign_id: int, entry_id: int, body: TavernLedgerEntryPatch
) -> TavernBundleResponse:
    """Edit a ledger entry, keeping the treasury in sync with gp changes."""
    state = get_or_create_state(db, campaign_id)
    entry = (
        db.query(TavernLedgerEntry)
        .filter(
            TavernLedgerEntry.id == entry_id,
            TavernLedgerEntry.campaign_id == campaign_id,
        )
        .first()
    )
    if not entry:
        raise TavernNotFoundError("Ledger entry not found")
    if body.net_change_gp is not None:
        delta = body.net_change_gp - entry.net_change_gp
        state.treasury_gp += delta
        entry.net_change_gp = body.net_change_gp
    if body.settled_day is not None:
        entry.settled_day = body.settled_day
    if body.payload_json is not None:
        entry.payload_json = body.payload_json
    db.commit()
    return build_bundle(db, campaign_id, state=state)


def delete_ledger_entry(
    db: Session, campaign_id: int, entry_id: int
) -> TavernBundleResponse:
    """Remove a ledger entry and reverse its treasury impact."""
    state = get_or_create_state(db, campaign_id)
    entry = (
        db.query(TavernLedgerEntry)
        .filter(
            TavernLedgerEntry.id == entry_id,
            TavernLedgerEntry.campaign_id == campaign_id,
        )
        .first()
    )
    if not entry:
        raise TavernNotFoundError("Ledger entry not found")
    state.treasury_gp -= entry.net_change_gp
    db.delete(entry)
    db.commit()
    return build_bundle(db, campaign_id, state=state)


DEFAULT_TAVERN_PROMPT = (
    "top-down fantasy tavern interior battlemap, candlelit common room, "
    "wooden beams and tables, stone fireplace, barrels and mugs, "
    "painterly dungeon-crawl map style, no text, no labels, no people"
)

TAVERN_ART_FOLDER = "Taverns"


def tavern_art_path(campaign_id: int) -> Path:
    """Filesystem path of a campaign's tavern art under the maps library."""
    return Path(MAPS_DIR) / TAVERN_ART_FOLDER / f"campaign-{campaign_id}.png"


def tavern_art_exists(campaign_id: int) -> bool:
    """Whether tavern art has been generated for this campaign."""
    return tavern_art_path(campaign_id).is_file()


def generate_tavern_art(campaign_id: int, prompt: str | None = None) -> Path:
    """Render tavern banner art with ComfyUI and store it under MAPS_DIR/Taverns.

    The file lives inside the maps library, so the DM can place it on the
    gameboard with the existing map picker. ``comfyui`` errors
    (ComfyCancelledError, RuntimeError, TimeoutError) propagate to the route,
    which maps them to 409/502.
    """
    text = (prompt or "").strip() or DEFAULT_TAVERN_PROMPT
    data = comfyui.generate_image(prompt=text)
    path = tavern_art_path(campaign_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def delete_tavern_art(campaign_id: int) -> bool:
    """Remove a campaign's tavern art file; True when one was deleted."""
    path = tavern_art_path(campaign_id)
    if path.is_file():
        path.unlink()
        return True
    return False
