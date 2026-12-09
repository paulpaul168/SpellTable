"""Tavern API characterization tests: state, catalog, purchases, settlement, ledger.

These lock in the CURRENT behavior of the tavern simulation; the hardening
phase flips only the tests that correspond to intentional changes.
"""

from uuid import uuid4

from app.models.campaign_tavern import TavernLedgerEntry
from app.services.comfyui import ComfyCancelledError
from app.services.tavern_service import DEFAULT_TAVERN_PROMPT, tavern_art_path

TAVERN = "/campaigns/{cid}/tavern"
ART = "/campaigns/{cid}/tavern/art"


def _campaign_id(client, admin_headers) -> int:
    response = client.post(
        "/campaigns/",
        json={"name": f"Tavern Camp {uuid4().hex[:8]}", "description": "t"},
        headers=admin_headers,
    )
    assert response.status_code == 200, response.text
    return response.json()["id"]


def _bundle(client, admin_headers, cid) -> dict:
    response = client.get(TAVERN.format(cid=cid), headers=admin_headers)
    assert response.status_code == 200, response.text
    return response.json()


def _create_definition(client, admin_headers, cid, **overrides) -> int:
    payload = {
        "name": f"Option {uuid4().hex[:6]}",
        "description": "test option",
        "purchase_cost_gp": 0,
        "setup_days": 0,
        "effect_json": None,
        "sort_order": 0,
    }
    payload.update(overrides)
    response = client.post(
        TAVERN.format(cid=cid) + "/definitions", json=payload, headers=admin_headers
    )
    assert response.status_code == 200, response.text
    bundle = response.json()
    return bundle["definitions"][-1]["id"]


def _purchase(client, admin_headers, cid, definition_id) -> dict:
    response = client.post(
        TAVERN.format(cid=cid) + "/instances",
        json={"definition_id": definition_id},
        headers=admin_headers,
    )
    assert response.status_code == 200, response.text
    bundle = response.json()
    return next(i for i in bundle["instances"] if i["definition_id"] == definition_id)


def test_bundle_defaults(client, admin_headers):
    cid = _campaign_id(client, admin_headers)

    bundle = _bundle(client, admin_headers, cid)

    state = bundle["state"]
    assert state["current_day"] == 0
    assert state["valuation"] == 0
    assert state["condition"] == "modest"
    assert state["treasury_gp"] == 0
    assert state["days_per_tenday"] == 10
    assert bundle["multipliers"] == {"profit": 5, "loss": 5}
    assert bundle["definitions"] == []
    assert bundle["instances"] == []
    assert bundle["ledger"] == []
    assert bundle["active_effects"] == {
        "fixed_income_gp_per_tenday": 0,
        "recurring_cost_gp_per_tenday": 0,
        "business_roll_bonus": 0,
        "valuation_bonus": 0,
        "flags": [],
    }


def test_update_state_validates_condition(client, admin_headers):
    cid = _campaign_id(client, admin_headers)

    response = client.put(
        TAVERN.format(cid=cid) + "/state",
        json={"condition": "royal"},
        headers=admin_headers,
    )
    assert response.status_code == 400
    assert "Invalid condition" in response.json()["detail"]

    response = client.put(
        TAVERN.format(cid=cid) + "/state",
        json={"condition": " wealthy "},
        headers=admin_headers,
    )
    assert response.status_code == 200
    bundle = response.json()
    assert bundle["state"]["condition"] == "wealthy"
    assert bundle["multipliers"] == {"profit": 9, "loss": 8}


def test_state_update_promotes_ready_instances(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    definition_id = _create_definition(client, admin_headers, cid, setup_days=5)
    instance = _purchase(client, admin_headers, cid, definition_id)
    assert instance["status"] == "pending_setup"
    assert instance["activates_on_day"] == 5

    response = client.put(
        TAVERN.format(cid=cid) + "/state",
        json={"current_day": 10},
        headers=admin_headers,
    )
    assert response.status_code == 200
    statuses = {i["id"]: i["status"] for i in response.json()["instances"]}
    assert statuses[instance["id"]] == "active"


def test_advance_days_promotes_after_setup(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    definition_id = _create_definition(
        client,
        admin_headers,
        cid,
        setup_days=5,
        effect_json={"kind": "fixed_income_gp_per_tenday", "amount": 10},
    )
    instance = _purchase(client, admin_headers, cid, definition_id)

    response = client.post(
        TAVERN.format(cid=cid) + "/advance-days",
        json={"days": 4},
        headers=admin_headers,
    )
    assert response.status_code == 200
    bundle = response.json()
    assert bundle["state"]["current_day"] == 4
    assert (
        next(i for i in bundle["instances"] if i["id"] == instance["id"])["status"]
        == "pending_setup"
    )
    assert bundle["active_effects"]["fixed_income_gp_per_tenday"] == 0

    response = client.post(
        TAVERN.format(cid=cid) + "/advance-days",
        json={"days": 2},
        headers=admin_headers,
    )
    bundle = response.json()
    assert bundle["state"]["current_day"] == 6
    assert (
        next(i for i in bundle["instances"] if i["id"] == instance["id"])["status"]
        == "active"
    )
    assert bundle["active_effects"]["fixed_income_gp_per_tenday"] == 10


def test_zero_setup_days_activates_immediately(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    definition_id = _create_definition(client, admin_headers, cid, setup_days=0)

    instance = _purchase(client, admin_headers, cid, definition_id)

    assert instance["status"] == "active"
    assert instance["purchased_on_day"] == 0
    assert instance["activates_on_day"] == 0


def test_definition_update_and_missing(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    definition_id = _create_definition(client, admin_headers, cid)

    response = client.put(
        TAVERN.format(cid=cid) + f"/definitions/{definition_id}",
        json={"name": "Renamed Option", "is_archived": True},
        headers=admin_headers,
    )
    assert response.status_code == 200
    definition = next(
        d for d in response.json()["definitions"] if d["id"] == definition_id
    )
    assert definition["name"] == "Renamed Option"
    assert definition["is_archived"] is True

    response = client.put(
        TAVERN.format(cid=cid) + "/definitions/999999",
        json={"name": "Ghost"},
        headers=admin_headers,
    )
    assert response.status_code == 404


def test_instance_cancel_is_the_only_patch(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    definition_id = _create_definition(client, admin_headers, cid)
    instance = _purchase(client, admin_headers, cid, definition_id)

    response = client.patch(
        TAVERN.format(cid=cid) + f"/instances/{instance['id']}",
        json={"status": "active"},
        headers=admin_headers,
    )
    assert response.status_code == 400

    response = client.patch(
        TAVERN.format(cid=cid) + f"/instances/{instance['id']}",
        json={"status": "cancelled"},
        headers=admin_headers,
    )
    assert response.status_code == 200
    statuses = {i["id"]: i["status"] for i in response.json()["instances"]}
    assert statuses[instance["id"]] == "cancelled"

    response = client.patch(
        TAVERN.format(cid=cid) + "/instances/999999",
        json={"status": "cancelled"},
        headers=admin_headers,
    )
    assert response.status_code == 404


def test_cancelled_instance_stops_contributing_effects(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    definition_id = _create_definition(
        client,
        admin_headers,
        cid,
        effect_json={"kind": "recurring_cost_gp_per_tenday", "amount": 25},
    )
    instance = _purchase(client, admin_headers, cid, definition_id)
    assert instance["status"] == "active"

    client.patch(
        TAVERN.format(cid=cid) + f"/instances/{instance['id']}",
        json={"status": "cancelled"},
        headers=admin_headers,
    )

    bundle = _bundle(client, admin_headers, cid)
    assert bundle["active_effects"]["recurring_cost_gp_per_tenday"] == 0


def test_settle_preview_does_not_apply(client, admin_headers):
    cid = _campaign_id(client, admin_headers)

    response = client.post(
        TAVERN.format(cid=cid) + "/settle-tenday",
        json={"raw_table_gp": 50, "is_profit": True, "apply": False},
        headers=admin_headers,
    )
    assert response.status_code == 200
    result = response.json()
    assert result["treasury_gp_after"] is None
    assert result["ledger_entry"] is None
    assert result["preview"]["settlement"]["net_change_gp"] == 250

    bundle = _bundle(client, admin_headers, cid)
    assert bundle["state"]["treasury_gp"] == 0
    assert bundle["ledger"] == []


def test_settle_manual_gp_applies_to_treasury(client, admin_headers):
    cid = _campaign_id(client, admin_headers)

    response = client.post(
        TAVERN.format(cid=cid) + "/settle-tenday",
        json={"raw_table_gp": 50, "is_profit": True, "apply": True},
        headers=admin_headers,
    )
    assert response.status_code == 200
    result = response.json()
    assert result["treasury_gp_after"] == 250
    entry = result["ledger_entry"]
    assert entry["net_change_gp"] == 250
    assert entry["settled_day"] == 0
    assert entry["payload_json"]["settlement"]["business_component_gp"] == 250

    bundle = _bundle(client, admin_headers, cid)
    assert bundle["state"]["treasury_gp"] == 250
    assert len(bundle["ledger"]) == 1


def test_settle_business_table_profit(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    client.put(
        TAVERN.format(cid=cid) + "/state",
        json={"valuation": 30},
        headers=admin_headers,
    )

    # 80 + 30 = 110 -> excellent_profit (4d10, range 4-40); entered sum 20
    response = client.post(
        TAVERN.format(cid=cid) + "/settle-tenday",
        json={
            "d100_roll": 80,
            "use_business_table": True,
            "effect_dice_sum": 20,
            "apply": True,
        },
        headers=admin_headers,
    )
    assert response.status_code == 200
    result = response.json()
    assert result["preview"]["business_check_total"] == 110
    assert result["preview"]["business_table"]["row_id"] == "excellent_profit"
    # 20 raw profit gp * modest profit multiplier 5
    assert result["treasury_gp_after"] == 100


def test_settle_business_table_loss(client, admin_headers):
    cid = _campaign_id(client, admin_headers)

    # 10 + 0 = 10 -> major_loss (2d10, range 2-20); entered sum 10
    response = client.post(
        TAVERN.format(cid=cid) + "/settle-tenday",
        json={
            "d100_roll": 10,
            "use_business_table": True,
            "effect_dice_sum": 10,
            "apply": True,
        },
        headers=admin_headers,
    )
    assert response.status_code == 200
    result = response.json()
    assert result["preview"]["business_table"]["row_id"] == "major_loss"
    # 10 raw loss gp * modest loss multiplier 5
    assert result["treasury_gp_after"] == -50


def test_settle_business_table_validation(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    base = TAVERN.format(cid=cid) + "/settle-tenday"

    response = client.post(
        base,
        json={"use_business_table": True, "effect_dice_sum": 5},
        headers=admin_headers,
    )
    assert response.status_code == 400
    assert "d100_roll" in response.json()["detail"]

    response = client.post(
        base, json={"d100_roll": 50, "use_business_table": True}, headers=admin_headers
    )
    assert response.status_code == 400
    assert "effect_dice_sum" in response.json()["detail"]

    # 50 + 0 = 50 -> break_even (0d10, valid sum 0 only)
    response = client.post(
        base,
        json={"d100_roll": 50, "use_business_table": True, "effect_dice_sum": 5},
        headers=admin_headers,
    )
    assert response.status_code == 400
    assert "0 und 0" in response.json()["detail"]

    response = client.post(
        base,
        json={"d100_roll": 0, "use_business_table": True, "effect_dice_sum": 5},
        headers=admin_headers,
    )
    assert response.status_code == 422

    response = client.post(
        base, json={"raw_table_gp": -5, "apply": True}, headers=admin_headers
    )
    assert response.status_code == 422


def test_settle_includes_active_effects(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    _create_definition(
        client,
        admin_headers,
        cid,
        effect_json={"kind": "fixed_income_gp_per_tenday", "amount": 10},
    )
    # buy every definition so the fixed income is active
    for definition in _bundle(client, admin_headers, cid)["definitions"]:
        _purchase(client, admin_headers, cid, definition["id"])

    response = client.post(
        TAVERN.format(cid=cid) + "/settle-tenday",
        json={"raw_table_gp": 0, "is_profit": True, "apply": True},
        headers=admin_headers,
    )
    assert response.status_code == 200
    result = response.json()
    # breakeven business (0) + fixed income 10
    assert result["preview"]["settlement"]["net_change_gp"] == 10
    assert result["treasury_gp_after"] == 10


def test_ledger_manual_add_patch_delete(client, admin_headers):
    cid = _campaign_id(client, admin_headers)

    response = client.post(
        TAVERN.format(cid=cid) + "/ledger",
        json={"settled_day": 3, "net_change_gp": -20, "note": "roofs repaired"},
        headers=admin_headers,
    )
    assert response.status_code == 200
    bundle = response.json()
    assert bundle["state"]["treasury_gp"] == -20
    entry_id = bundle["ledger"][0]["id"]
    assert bundle["ledger"][0]["payload_json"]["manual_entry"] is True

    response = client.patch(
        TAVERN.format(cid=cid) + f"/ledger/{entry_id}",
        json={"net_change_gp": 30},
        headers=admin_headers,
    )
    assert response.status_code == 200
    # treasury delta: entry -20 -> +30 means +50, so -20 + 50 = 30
    assert response.json()["state"]["treasury_gp"] == 30

    response = client.delete(
        TAVERN.format(cid=cid) + f"/ledger/{entry_id}", headers=admin_headers
    )
    assert response.status_code == 200
    # deleting reverses the entry's current net (+30), back to the pre-entry 0
    assert response.json()["state"]["treasury_gp"] == 0

    response = client.delete(
        TAVERN.format(cid=cid) + "/ledger/999999", headers=admin_headers
    )
    assert response.status_code == 404


def test_catalog_export_and_import(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    _create_definition(
        client,
        admin_headers,
        cid,
        name="Bouncers",
        purchase_cost_gp=100,
        setup_days=2,
        effect_json={"kind": "business_roll_bonus", "amount": 2},
    )
    _create_definition(client, admin_headers, cid, name="Insurance")

    response = client.get(
        TAVERN.format(cid=cid) + "/catalog-export",
        params={"catalog_name": "Pack"},
        headers=admin_headers,
    )
    assert response.status_code == 200
    exported = response.json()
    assert exported["version"] == 1
    assert exported["catalog_name"] == "Pack"
    names = [d["name"] for d in exported["definitions"]]
    assert names == ["Bouncers", "Insurance"]
    assert exported["definitions"][0]["group"] is None

    # append: existing names are skipped, new one added
    response = client.post(
        TAVERN.format(cid=cid) + "/catalog-import",
        json={
            "mode": "append",
            "definitions": [
                {"name": "Bouncers"},
                {"name": "Guards"},
            ],
        },
        headers=admin_headers,
    )
    assert response.status_code == 200
    result = response.json()
    assert result["added"] == 1
    assert result["skipped"] == 1
    assert len(result["bundle"]["definitions"]) == 3

    # replace_all wipes everything first
    response = client.post(
        TAVERN.format(cid=cid) + "/catalog-import",
        json={"mode": "replace_all", "definitions": [{"name": "Only One"}]},
        headers=admin_headers,
    )
    assert response.status_code == 200
    result = response.json()
    assert result["added"] == 1
    assert [d["name"] for d in result["bundle"]["definitions"]] == ["Only One"]


def test_reset_keeps_catalog_definitions(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    definition_id = _create_definition(client, admin_headers, cid, setup_days=5)
    _purchase(client, admin_headers, cid, definition_id)
    client.post(
        TAVERN.format(cid=cid) + "/settle-tenday",
        json={"raw_table_gp": 50, "is_profit": True, "apply": True},
        headers=admin_headers,
    )

    response = client.post(TAVERN.format(cid=cid) + "/reset", headers=admin_headers)
    assert response.status_code == 200
    bundle = response.json()
    assert bundle["state"]["current_day"] == 0
    assert bundle["state"]["treasury_gp"] == 0
    assert bundle["state"]["condition"] == "modest"
    assert bundle["instances"] == []
    assert bundle["ledger"] == []
    assert len(bundle["definitions"]) == 1


def test_business_table_reference_and_preview(client, admin_headers):
    cid = _campaign_id(client, admin_headers)

    response = client.get(
        TAVERN.format(cid=cid) + "/business-table", headers=admin_headers
    )
    assert response.status_code == 200
    table = response.json()
    assert len(table["rows"]) == 10
    assert table["rows"][0]["result_band"] == "≤ 0"
    assert "valuation" in table["formula_en"]

    client.put(
        TAVERN.format(cid=cid) + "/state",
        json={"valuation": 30, "situational_business_bonus": 20},
        headers=admin_headers,
    )
    response = client.post(
        TAVERN.format(cid=cid) + "/business-table-preview",
        json={"d100_roll": 10},
        headers=admin_headers,
    )
    assert response.status_code == 200
    preview = response.json()
    assert preview["check_total"] == 60
    assert preview["row_id"] == "break_even"
    assert preview["outcome"] == "breakeven"
    assert preview["d10_count"] == 0
    assert preview["modifier_breakdown"] == {
        "d100": 10,
        "valuation": 30,
        "valuation_bonus_upgrades": 0,
        "situational_bonus": 20,
        "roll_bonus_upgrades": 0,
    }


def test_access_control(client, admin_headers, user_headers):
    cid = _campaign_id(client, admin_headers)
    _payload, headers = user_headers

    response = client.get(TAVERN.format(cid=cid), headers=headers)
    assert response.status_code == 403

    response = client.get(TAVERN.format(cid=999999), headers=admin_headers)
    assert response.status_code == 404


def test_definition_rejects_invalid_effects(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    base = TAVERN.format(cid=cid) + "/definitions"

    def _try(effect):
        return client.post(
            base,
            json={"name": f"Eff {uuid4().hex[:6]}", "effect_json": effect},
            headers=admin_headers,
        )

    unknown_kind = _try({"kind": "magic_beans", "amount": 1})
    assert unknown_kind.status_code == 400
    assert "effect_json" in unknown_kind.json()["detail"]

    assert _try({"kind": "fixed_income_gp_per_tenday", "amount": -5}).status_code == 400
    assert _try({"kind": "business_roll_bonus", "amountt": 2}).status_code == 400
    assert _try({"kind": "flag", "key": "   "}).status_code == 400
    assert _try(["oops"]).status_code == 400

    # valid shapes still pass: effect list, negative roll bonus
    ok = _try(
        [
            {"kind": "flag", "key": "bouncers"},
            {"kind": "business_roll_bonus", "amount": -2},
        ]
    )
    assert ok.status_code == 200


def test_update_definition_validates_effects(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    definition_id = _create_definition(client, admin_headers, cid)

    response = client.put(
        TAVERN.format(cid=cid) + f"/definitions/{definition_id}",
        json={"effect_json": {"kind": "nope"}},
        headers=admin_headers,
    )
    assert response.status_code == 400

    response = client.put(
        TAVERN.format(cid=cid) + f"/definitions/{definition_id}",
        json={"effect_json": {"kind": "valuation_bonus", "amount": 3}},
        headers=admin_headers,
    )
    assert response.status_code == 200


def test_import_catalog_rejects_invalid_effects_atomically(client, admin_headers):
    cid = _campaign_id(client, admin_headers)

    response = client.post(
        TAVERN.format(cid=cid) + "/catalog-import",
        json={
            "mode": "append",
            "definitions": [
                {"name": "Good One"},
                {"name": "Bad", "effect_json": {"kind": "wizard"}},
            ],
        },
        headers=admin_headers,
    )
    assert response.status_code == 400
    assert "effect_json" in response.json()["detail"]

    # a rejected import must not leave partial definitions behind
    bundle = _bundle(client, admin_headers, cid)
    assert bundle["definitions"] == []


def test_purchase_charges_treasury_and_writes_ledger(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    definition_id = _create_definition(client, admin_headers, cid, purchase_cost_gp=100)

    response = client.post(
        TAVERN.format(cid=cid) + "/instances",
        json={"definition_id": definition_id},
        headers=admin_headers,
    )
    assert response.status_code == 200, response.text
    bundle = response.json()

    assert bundle["state"]["treasury_gp"] == -100
    purchases = [e for e in bundle["ledger"] if e["payload_json"].get("purchase")]
    assert len(purchases) == 1
    purchase = purchases[0]
    assert purchase["net_change_gp"] == -100
    assert purchase["settled_day"] == 0
    assert purchase["payload_json"]["definition_id"] == definition_id
    assert purchase["payload_json"]["cost_gp"] == 100


def test_zero_cost_purchase_writes_no_ledger_entry(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    definition_id = _create_definition(client, admin_headers, cid, purchase_cost_gp=0)

    response = client.post(
        TAVERN.format(cid=cid) + "/instances",
        json={"definition_id": definition_id},
        headers=admin_headers,
    )
    assert response.status_code == 200
    bundle = response.json()
    assert bundle["state"]["treasury_gp"] == 0
    assert bundle["ledger"] == []


def test_second_settlement_in_same_tenday_conflicts(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    base = TAVERN.format(cid=cid) + "/settle-tenday"
    body = {"raw_table_gp": 10, "is_profit": True, "apply": True}

    first = client.post(base, json=body, headers=admin_headers)
    assert first.status_code == 200
    assert first.json()["treasury_gp_after"] == 50  # 10 * modest profit mult 5

    second = client.post(base, json=body, headers=admin_headers)
    assert second.status_code == 409
    assert "already settled" in second.json()["detail"]

    # preview-only settlement stays possible at any time
    preview = client.post(base, json={**body, "apply": False}, headers=admin_headers)
    assert preview.status_code == 200

    # force bypasses the conflict
    forced = client.post(base, json={**body, "force": True}, headers=admin_headers)
    assert forced.status_code == 200
    assert forced.json()["treasury_gp_after"] == 100


def test_bundle_exposes_tenday_index(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    assert _bundle(client, admin_headers, cid)["tenday_index"] == 0

    client.post(
        TAVERN.format(cid=cid) + "/advance-days",
        json={"days": 25},
        headers=admin_headers,
    )
    assert _bundle(client, admin_headers, cid)["tenday_index"] == 2


def test_settlement_allowed_in_next_tenday(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    base = TAVERN.format(cid=cid) + "/settle-tenday"
    body = {"raw_table_gp": 10, "is_profit": True, "apply": True}

    assert client.post(base, json=body, headers=admin_headers).status_code == 200
    assert client.post(base, json=body, headers=admin_headers).status_code == 409

    client.post(
        TAVERN.format(cid=cid) + "/advance-days",
        json={"days": 10},
        headers=admin_headers,
    )

    response = client.post(base, json=body, headers=admin_headers)
    assert response.status_code == 200
    assert response.json()["treasury_gp_after"] == 100


def test_manual_ledger_entry_does_not_block_settlement(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    client.post(
        TAVERN.format(cid=cid) + "/ledger",
        json={"settled_day": 0, "net_change_gp": -20, "note": "repairs"},
        headers=admin_headers,
    )

    response = client.post(
        TAVERN.format(cid=cid) + "/settle-tenday",
        json={"raw_table_gp": 10, "is_profit": True, "apply": True},
        headers=admin_headers,
    )
    assert response.status_code == 200
    assert response.json()["treasury_gp_after"] == 30  # -20 + 50


def test_purchase_entry_does_not_block_settlement(client, admin_headers):
    cid = _campaign_id(client, admin_headers)
    definition_id = _create_definition(client, admin_headers, cid, purchase_cost_gp=50)
    client.post(
        TAVERN.format(cid=cid) + "/instances",
        json={"definition_id": definition_id},
        headers=admin_headers,
    )

    response = client.post(
        TAVERN.format(cid=cid) + "/settle-tenday",
        json={"raw_table_gp": 10, "is_profit": True, "apply": True},
        headers=admin_headers,
    )
    assert response.status_code == 200
    assert response.json()["treasury_gp_after"] == 0  # -50 + 50


def test_legacy_settlement_entry_blocks_tenday(client, admin_headers, db):
    cid = _campaign_id(client, admin_headers)
    # simulate a pre-marker ledger row written by the old code
    db.add(
        TavernLedgerEntry(
            campaign_id=cid,
            settled_day=0,
            payload_json={
                "settlement": {"net_change_gp": 50},
                "d100_roll": 50,
                "business_check_total": 50,
                "active_flags": [],
            },
            net_change_gp=50,
        )
    )
    db.commit()

    response = client.post(
        TAVERN.format(cid=cid) + "/settle-tenday",
        json={"raw_table_gp": 10, "is_profit": True, "apply": True},
        headers=admin_headers,
    )
    assert response.status_code == 409


def test_days_per_tenday_must_be_positive(client, admin_headers):
    cid = _campaign_id(client, admin_headers)

    response = client.put(
        TAVERN.format(cid=cid) + "/state",
        json={"days_per_tenday": 0},
        headers=admin_headers,
    )
    assert response.status_code == 422


def test_settle_preview_carries_tenday_markers(client, admin_headers):
    cid = _campaign_id(client, admin_headers)

    response = client.post(
        TAVERN.format(cid=cid) + "/settle-tenday",
        json={"raw_table_gp": 5, "is_profit": True, "apply": True},
        headers=admin_headers,
    )
    assert response.status_code == 200
    result = response.json()
    preview = result["preview"]
    assert preview["tenday_settlement"] is True
    assert preview["tenday_index"] == 0
    assert preview["settlement"]["profit_multiplier"] == 5
    assert preview["settlement"]["net_change_gp"] == 25
    assert preview["business_table"] is None

    # the persisted ledger payload keeps the same typed structure
    payload = result["ledger_entry"]["payload_json"]
    assert payload["tenday_settlement"] is True
    assert payload["settlement"]["net_change_gp"] == 25


def test_tavern_art_get_missing_is_404(client, admin_headers):
    cid = _campaign_id(client, admin_headers)

    response = client.get(ART.format(cid=cid), headers=admin_headers)

    assert response.status_code == 404


def test_tavern_art_get_requires_campaign_access(client, admin_headers, user_headers):
    cid = _campaign_id(client, admin_headers)
    _payload, headers = user_headers

    response = client.get(ART.format(cid=cid), headers=headers)

    assert response.status_code == 403


def test_tavern_art_generate_requires_admin(client, admin_headers, user_headers):
    cid = _campaign_id(client, admin_headers)
    _payload, headers = user_headers

    response = client.post(ART.format(cid=cid), json={}, headers=headers)

    assert response.status_code == 403


def test_tavern_art_generate_without_comfyui_is_503(client, admin_headers, monkeypatch):
    cid = _campaign_id(client, admin_headers)
    monkeypatch.setattr("app.services.comfyui.is_configured", lambda: False)

    response = client.post(
        ART.format(cid=cid), json={"prompt": "x"}, headers=admin_headers
    )

    assert response.status_code == 503


def test_tavern_art_generate_writes_and_serves_png(client, admin_headers, monkeypatch):
    cid = _campaign_id(client, admin_headers)
    fake_png = b"\x89PNG\r\n\x1a\nrest"
    prompts: list[str] = []

    def fake_generate(*, prompt: str, **kwargs: object) -> bytes:
        prompts.append(prompt)
        return fake_png

    monkeypatch.setattr("app.services.comfyui.is_configured", lambda: True)
    monkeypatch.setattr("app.services.comfyui.generate_image", fake_generate)

    response = client.post(
        ART.format(cid=cid), json={"prompt": "cozy tavern"}, headers=admin_headers
    )

    assert response.status_code == 200, response.text
    assert response.json() == {
        "ok": True,
        "folder": "Taverns",
        "filename": f"campaign-{cid}.png",
    }
    assert prompts == ["cozy tavern"]

    art = client.get(ART.format(cid=cid), headers=admin_headers)
    assert art.status_code == 200
    assert art.headers["content-type"] == "image/png"
    assert art.content == fake_png


def test_tavern_art_generate_blank_prompt_uses_default(
    client, admin_headers, monkeypatch
):
    cid = _campaign_id(client, admin_headers)
    captured: dict[str, object] = {}

    def fake_generate(*, prompt: str, **kwargs: object) -> bytes:
        captured["prompt"] = prompt
        return b"png"

    monkeypatch.setattr("app.services.comfyui.is_configured", lambda: True)
    monkeypatch.setattr("app.services.comfyui.generate_image", fake_generate)

    response = client.post(
        ART.format(cid=cid), json={"prompt": "   "}, headers=admin_headers
    )

    assert response.status_code == 200
    assert captured["prompt"] == DEFAULT_TAVERN_PROMPT


def test_tavern_art_generate_cancelled_is_409(client, admin_headers, monkeypatch):
    cid = _campaign_id(client, admin_headers)

    def fake_generate(*, prompt: str, **kwargs: object) -> bytes:
        raise ComfyCancelledError("Cancelled")

    monkeypatch.setattr("app.services.comfyui.is_configured", lambda: True)
    monkeypatch.setattr("app.services.comfyui.generate_image", fake_generate)

    response = client.post(ART.format(cid=cid), json={}, headers=admin_headers)

    assert response.status_code == 409


def test_tavern_art_generate_failure_is_502(client, admin_headers, monkeypatch):
    cid = _campaign_id(client, admin_headers)

    def fake_generate(*, prompt: str, **kwargs: object) -> bytes:
        raise RuntimeError("ComfyUI job failed")

    monkeypatch.setattr("app.services.comfyui.is_configured", lambda: True)
    monkeypatch.setattr("app.services.comfyui.generate_image", fake_generate)

    response = client.post(ART.format(cid=cid), json={}, headers=admin_headers)

    assert response.status_code == 502


def test_tavern_art_delete_missing_is_404(client, admin_headers):
    cid = _campaign_id(client, admin_headers)

    response = client.delete(ART.format(cid=cid), headers=admin_headers)

    assert response.status_code == 404


def test_tavern_art_delete_removes_file(client, admin_headers, monkeypatch):
    cid = _campaign_id(client, admin_headers)
    monkeypatch.setattr("app.services.comfyui.is_configured", lambda: True)
    monkeypatch.setattr(
        "app.services.comfyui.generate_image",
        lambda *, prompt: b"png",
    )
    generated = client.post(ART.format(cid=cid), json={}, headers=admin_headers)
    assert generated.status_code == 200

    response = client.delete(ART.format(cid=cid), headers=admin_headers)

    assert response.status_code == 200
    assert tavern_art_path(cid).exists() is False
    missing = client.get(ART.format(cid=cid), headers=admin_headers)
    assert missing.status_code == 404
