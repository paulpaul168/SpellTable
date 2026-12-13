"""
Tavern simulation API: state, catalog, purchases, day advancement, tenday settlement.

Business logic lives in ``app/services/tavern_service.py``; these endpoints
only handle HTTP concerns (parsing, auth, campaign access, status codes).
"""

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from loguru import logger
from sqlalchemy.orm import Session

from ..core.auth import get_current_active_user, require_admin_role
from ..core.database import get_db
from ..core.tavern_business_table import business_table_reference_rows
from ..models.campaign import Campaign
from ..models.campaign_tavern import (
    TavernAdvanceDaysBody,
    TavernArtGenerateBody,
    TavernBundleResponse,
    TavernBusinessPreviewBody,
    TavernBusinessPreviewResponse,
    TavernBusinessTableResponse,
    TavernBusinessTableRowRef,
    TavernCatalogExportResponse,
    TavernCatalogImportBody,
    TavernCatalogImportResult,
    TavernLedgerEntryPatch,
    TavernLedgerManualBody,
    TavernOptionDefinitionCreate,
    TavernOptionDefinitionUpdate,
    TavernOptionInstanceCreate,
    TavernOptionInstancePatch,
    TavernSettleTendayBody,
    TavernSettleTendayResult,
    TavernStateUpdate,
)
from ..models.user import User
from ..services import comfyui
from ..services.campaign_service import user_has_campaign_access
from ..services.tavern_service import (
    TAVERN_ART_FOLDER,
    TavernConflictError,
    TavernNotFoundError,
    TavernValidationError,
    add_ledger_entry,
    advance_days,
    build_bundle,
    create_definition,
    create_instance,
    delete_ledger_entry,
    delete_tavern_art,
    export_catalog,
    generate_tavern_art,
    get_campaign,
    import_catalog,
    patch_instance,
    patch_ledger_entry,
    preview_business_table,
    reset_simulation,
    settle_tenday,
    tavern_art_exists,
    tavern_art_path,
    update_definition,
    update_state,
)

router = APIRouter()


def _load_campaign(db: Session, campaign_id: int, user: User) -> Campaign:
    """Fetch the campaign; 404 when missing, 403 when the user lacks access."""
    campaign = get_campaign(db, campaign_id)
    if not campaign:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Campaign not found"
        )
    if not user_has_campaign_access(db, campaign_id, user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied to this campaign",
        )
    return campaign


@router.get(
    "/campaigns/{campaign_id}/tavern",
    response_model=TavernBundleResponse,
)
async def get_tavern(
    campaign_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    _load_campaign(db, campaign_id, current_user)
    return build_bundle(db, campaign_id)


@router.get(
    "/campaigns/{campaign_id}/tavern/business-table",
    response_model=TavernBusinessTableResponse,
)
async def get_tavern_business_table(
    campaign_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    _load_campaign(db, campaign_id, current_user)
    rows = [TavernBusinessTableRowRef(**r) for r in business_table_reference_rows()]
    return TavernBusinessTableResponse(
        formula_de="1d100 + Bewertung + sonstige Boni (einmal pro Tenday)",
        formula_en="1d100 + valuation + other bonuses (once per tenday)",
        rows=rows,
    )


@router.post(
    "/campaigns/{campaign_id}/tavern/business-table-preview",
    response_model=TavernBusinessPreviewResponse,
)
async def preview_tavern_business_table(
    campaign_id: int,
    body: TavernBusinessPreviewBody,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    _load_campaign(db, campaign_id, current_user)
    try:
        return preview_business_table(db, campaign_id, body.d100_roll)
    except TavernValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        ) from e


@router.get(
    "/campaigns/{campaign_id}/tavern/catalog-export",
    response_model=TavernCatalogExportResponse,
)
async def export_tavern_catalog(
    campaign_id: int,
    catalog_name: str | None = Query(None),
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    _load_campaign(db, campaign_id, _admin)
    return export_catalog(db, campaign_id, catalog_name)


@router.post(
    "/campaigns/{campaign_id}/tavern/catalog-import",
    response_model=TavernCatalogImportResult,
)
async def import_tavern_catalog(
    campaign_id: int,
    body: TavernCatalogImportBody,
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    _load_campaign(db, campaign_id, _admin)
    try:
        return import_catalog(db, campaign_id, body)
    except TavernValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        ) from e


@router.put(
    "/campaigns/{campaign_id}/tavern/state",
    response_model=TavernBundleResponse,
)
async def update_tavern_state(
    campaign_id: int,
    body: TavernStateUpdate,
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    _load_campaign(db, campaign_id, _admin)
    try:
        return update_state(db, campaign_id, body)
    except TavernValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        ) from e


@router.post(
    "/campaigns/{campaign_id}/tavern/reset",
    response_model=TavernBundleResponse,
)
async def reset_tavern_simulation(
    campaign_id: int,
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    """
    Reset simulation progress: default state, remove all purchases and ledger lines.
    Catalog definitions are kept.
    """
    _load_campaign(db, campaign_id, _admin)
    return reset_simulation(db, campaign_id)


@router.post(
    "/campaigns/{campaign_id}/tavern/advance-days",
    response_model=TavernBundleResponse,
)
async def advance_tavern_days(
    campaign_id: int,
    body: TavernAdvanceDaysBody,
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    _load_campaign(db, campaign_id, _admin)
    return advance_days(db, campaign_id, body.days)


@router.post(
    "/campaigns/{campaign_id}/tavern/definitions",
    response_model=TavernBundleResponse,
)
async def create_tavern_definition(
    campaign_id: int,
    body: TavernOptionDefinitionCreate,
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    _load_campaign(db, campaign_id, _admin)
    try:
        return create_definition(db, campaign_id, body)
    except TavernValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        ) from e


@router.put(
    "/campaigns/{campaign_id}/tavern/definitions/{definition_id}",
    response_model=TavernBundleResponse,
)
async def update_tavern_definition(
    campaign_id: int,
    definition_id: int,
    body: TavernOptionDefinitionUpdate,
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    _load_campaign(db, campaign_id, _admin)
    try:
        return update_definition(db, campaign_id, definition_id, body)
    except TavernNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e
    except TavernValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        ) from e


@router.post(
    "/campaigns/{campaign_id}/tavern/instances",
    response_model=TavernBundleResponse,
)
async def create_tavern_instance(
    campaign_id: int,
    body: TavernOptionInstanceCreate,
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    _load_campaign(db, campaign_id, _admin)
    try:
        return create_instance(db, campaign_id, body)
    except TavernNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e


@router.patch(
    "/campaigns/{campaign_id}/tavern/instances/{instance_id}",
    response_model=TavernBundleResponse,
)
async def patch_tavern_instance(
    campaign_id: int,
    instance_id: int,
    body: TavernOptionInstancePatch,
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    _load_campaign(db, campaign_id, _admin)
    try:
        return patch_instance(db, campaign_id, instance_id, body)
    except TavernValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        ) from e
    except TavernNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e


@router.post(
    "/campaigns/{campaign_id}/tavern/settle-tenday",
    response_model=TavernSettleTendayResult,
)
async def settle_tavern_tenday(
    campaign_id: int,
    body: TavernSettleTendayBody,
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    _load_campaign(db, campaign_id, _admin)
    try:
        return settle_tenday(db, campaign_id, body)
    except TavernConflictError as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e)) from e
    except TavernValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        ) from e


@router.post(
    "/campaigns/{campaign_id}/tavern/ledger",
    response_model=TavernBundleResponse,
)
async def add_tavern_ledger_entry(
    campaign_id: int,
    body: TavernLedgerManualBody,
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    _load_campaign(db, campaign_id, _admin)
    return add_ledger_entry(db, campaign_id, body)


@router.patch(
    "/campaigns/{campaign_id}/tavern/ledger/{entry_id}",
    response_model=TavernBundleResponse,
)
async def patch_tavern_ledger_entry(
    campaign_id: int,
    entry_id: int,
    body: TavernLedgerEntryPatch,
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    _load_campaign(db, campaign_id, _admin)
    try:
        return patch_ledger_entry(db, campaign_id, entry_id, body)
    except TavernNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e


@router.delete(
    "/campaigns/{campaign_id}/tavern/ledger/{entry_id}",
    response_model=TavernBundleResponse,
)
async def delete_tavern_ledger_entry(
    campaign_id: int,
    entry_id: int,
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    _load_campaign(db, campaign_id, _admin)
    try:
        return delete_ledger_entry(db, campaign_id, entry_id)
    except TavernNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e


@router.get("/campaigns/{campaign_id}/tavern/art")
async def get_tavern_art(
    campaign_id: int,
    _user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Serve the campaign's generated tavern art (404 while none exists)."""
    _load_campaign(db, campaign_id, _user)
    if not tavern_art_exists(campaign_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No tavern art generated yet",
        )
    return FileResponse(tavern_art_path(campaign_id), media_type="image/png")


@router.post("/campaigns/{campaign_id}/tavern/art")
async def generate_tavern_art_route(
    body: TavernArtGenerateBody,
    campaign_id: int,
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    """Render tavern banner art with ComfyUI and store it under maps/Taverns."""
    _load_campaign(db, campaign_id, _admin)
    if not comfyui.is_configured():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="ComfyUI is not configured (set COMFYUI_BASE_URL)",
        )
    try:
        path = await run_in_threadpool(generate_tavern_art, campaign_id, body.prompt)
    except comfyui.ComfyCancelledError as e:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(e)) from e
    except Exception as e:
        logger.exception("ComfyUI tavern art generation failed")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail=str(e)
        ) from e
    return {"ok": True, "folder": TAVERN_ART_FOLDER, "filename": path.name}


@router.delete("/campaigns/{campaign_id}/tavern/art")
async def delete_tavern_art_route(
    campaign_id: int,
    _admin: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    """Delete the campaign's generated tavern art file."""
    _load_campaign(db, campaign_id, _admin)
    if not delete_tavern_art(campaign_id):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No tavern art to delete",
        )
    return {"ok": True}
