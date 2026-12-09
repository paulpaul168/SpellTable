"""Business Results table lookup, dice instructions, and manual-sum resolution."""

import pytest

from app.core.tavern_business_table import (
    BUSINESS_TABLE_ROWS,
    build_roll_instructions,
    business_table_preview_payload,
    business_table_reference_rows,
    effect_dice_label,
    effect_dice_short_de,
    lookup_business_row,
    resolve_business_table_with_manual_sum,
    roll_sum_valid_range,
)

BOUNDARY_CASES = [
    (-10000, "catastrophic_loss"),
    (0, "catastrophic_loss"),
    (1, "major_loss"),
    (20, "major_loss"),
    (21, "minor_loss"),
    (40, "minor_loss"),
    (41, "break_even"),
    (60, "break_even"),
    (61, "minor_profit"),
    (80, "minor_profit"),
    (81, "solid_profit"),
    (90, "solid_profit"),
    (91, "major_profit"),
    (100, "major_profit"),
    (101, "excellent_profit"),
    (110, "excellent_profit"),
    (111, "exceptional_success"),
    (120, "exceptional_success"),
    (121, "legendary_success"),
    (10000, "legendary_success"),
]


@pytest.mark.parametrize("check_total,expected_row", BOUNDARY_CASES)
def test_lookup_business_row_boundaries(check_total, expected_row):
    assert lookup_business_row(check_total).row_id == expected_row


def test_lookup_out_of_range_falls_back_to_last_row():
    # Current behavior: anything beyond the table falls through to the last row.
    assert lookup_business_row(50000).row_id == "legendary_success"
    assert lookup_business_row(-50000).row_id == "legendary_success"


def test_effect_dice_labels():
    assert effect_dice_label(lookup_business_row(50)) == "0"  # break even
    assert effect_dice_label(lookup_business_row(10)) == "-2d10"  # major loss
    assert effect_dice_label(lookup_business_row(121)) == "+6d10"  # legendary


def test_effect_dice_short_de():
    assert effect_dice_short_de(lookup_business_row(50)) == "—"
    assert effect_dice_short_de(lookup_business_row(30)) == "1× W10"
    assert effect_dice_short_de(lookup_business_row(200)) == "6× W10"


@pytest.mark.parametrize(
    "row_id,expected",
    [
        ("break_even", (0, 0)),
        ("major_loss", (2, 20)),
        ("legendary_success", (6, 60)),
    ],
)
def test_roll_sum_valid_range(row_id, expected):
    row = next(r for r in BUSINESS_TABLE_ROWS if r.row_id == row_id)
    assert roll_sum_valid_range(row) == expected


def test_build_roll_instructions_breakeven():
    de, en, lo, hi = build_roll_instructions(lookup_business_row(50))

    assert "Kein W10" in de
    assert "No d10 roll" in en
    assert (lo, hi) == (0, 0)


def test_build_roll_instructions_loss():
    de, en, lo, hi = build_roll_instructions(lookup_business_row(10))

    assert "Verlust" in de
    assert "loss" in en
    assert (lo, hi) == (2, 20)


def test_build_roll_instructions_profit():
    de, en, lo, hi = build_roll_instructions(lookup_business_row(121))

    assert "Gewinn" in de
    assert "profit" in en
    assert (lo, hi) == (6, 60)


def test_resolve_profit_row():
    result = resolve_business_table_with_manual_sum(70, 5)

    assert result["row_id"] == "minor_profit"
    assert result["outcome"] == "profit"
    assert result["raw_table_gp"] == 5
    assert result["is_profit"] is True
    assert result["d10_count"] == 1
    assert result["effect_dice_sum_entered"] == 5


def test_resolve_loss_row():
    result = resolve_business_table_with_manual_sum(30, 5)

    assert result["row_id"] == "minor_loss"
    assert result["outcome"] == "loss"
    assert result["raw_table_gp"] == 5
    assert result["is_profit"] is False


def test_resolve_breakeven_row_requires_zero():
    result = resolve_business_table_with_manual_sum(50, 0)

    assert result["raw_table_gp"] == 0
    assert result["is_profit"] is True

    with pytest.raises(ValueError, match="0 und 0"):
        resolve_business_table_with_manual_sum(50, 5)


def test_resolve_rejects_sum_outside_range():
    with pytest.raises(ValueError, match="2 und 20"):
        resolve_business_table_with_manual_sum(10, 1)
    with pytest.raises(ValueError, match="2 und 20"):
        resolve_business_table_with_manual_sum(10, 25)


def test_preview_payload_shape():
    breakdown = {"d100": 80, "valuation": 30, "situational_bonus": 0}

    payload = business_table_preview_payload(
        d100_roll=80, check_total=110, modifier_breakdown=breakdown
    )

    assert payload["row_id"] == "excellent_profit"
    assert payload["check_total"] == 110
    assert payload["modifier_breakdown"] == breakdown
    assert payload["d10_count"] == 4
    assert payload["effect_dice_sum_min"] == 4
    assert payload["effect_dice_sum_max"] == 40
    assert payload["outcome"] == "profit"
    assert payload["narrative_hint"] is None
    assert "instruction_de" in payload and "instruction_en" in payload


def test_reference_rows():
    rows = business_table_reference_rows()

    assert len(rows) == len(BUSINESS_TABLE_ROWS) == 10
    assert rows[0]["result_band"] == "≤ 0"
    assert rows[1]["result_band"] == "1–20"
    assert rows[-1]["result_band"] == "≥ 121"
    assert rows[-1]["row_id"] == "legendary_success"
    assert rows[-1]["sum_range"] == "6–60"
    assert rows[3]["sum_range"] == "0"  # break even
    assert rows[-1]["narrative_hint"] == "Kleines narratives Bonus-Ereignis (DM)"
