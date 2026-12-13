"""Tavern simulation rules: conditions, effect aggregation, settlement math."""

import pytest

from app.core.tavern_rules import (
    CONDITION_MULTIPLIERS,
    VALID_TAVERN_CONDITIONS,
    aggregate_effects,
    business_check_total,
    effect_from_json,
    multipliers_for_condition,
    normalize_condition,
    settle_tenday_net,
)


def test_normalize_condition_lowercases_and_strips():
    assert normalize_condition("  Wealthy ") == "wealthy"


def test_every_known_condition_has_multiplier_pair():
    assert set(CONDITION_MULTIPLIERS) == set(VALID_TAVERN_CONDITIONS)
    for condition in VALID_TAVERN_CONDITIONS:
        profit, loss = multipliers_for_condition(condition)
        assert profit > 0 and loss > 0


def test_multipliers_for_unknown_condition_falls_back_to_modest():
    assert multipliers_for_condition("royal") == CONDITION_MULTIPLIERS["modest"]
    assert multipliers_for_condition("MOD E S T") == (5, 5)


def test_multipliers_are_case_insensitive():
    assert multipliers_for_condition("  Aristocratic") == (12, 10)


@pytest.mark.parametrize(
    "payload,expected",
    [
        ({"kind": "fixed_income_gp_per_tenday", "amount": 10}, True),
        ({"kind": "fixed_income_gp_per_tenday", "amount": 0}, True),
        ({"kind": "fixed_income_gp_per_tenday", "amount": -1}, False),
        ({"kind": "fixed_income_gp_per_tenday", "amount": "10"}, False),
        ({"kind": "fixed_income_gp_per_tenday"}, False),
        ({"kind": "recurring_cost_gp_per_tenday", "amount": 3}, True),
        ({"kind": "recurring_cost_gp_per_tenday", "amount": -1}, False),
        ({"kind": "business_roll_bonus", "amount": -5}, True),
        ({"kind": "valuation_bonus", "amount": 7}, True),
        ({"kind": "valuation_bonus", "amount": 1.5}, False),
        ({"kind": "flag", "key": "bouncers"}, True),
        ({"kind": "flag", "key": "  "}, False),
        ({"kind": "flag", "key": 5}, False),
        ({"kind": "unknown_kind", "amount": 1}, False),
        ({"amount": 1}, False),
        ("not-a-dict", False),
        (["list"], False),
        (None, False),
    ],
)
def test_effect_from_json(payload, expected):
    assert (effect_from_json(payload) is not None) is expected


def test_aggregate_effects_empty():
    assert aggregate_effects([]) == {
        "fixed_income_gp_per_tenday": 0,
        "recurring_cost_gp_per_tenday": 0,
        "business_roll_bonus": 0,
        "valuation_bonus": 0,
        "flags": [],
    }


def test_aggregate_effects_sums_and_dedupes_flags():
    effects = [
        {"kind": "fixed_income_gp_per_tenday", "amount": 10},
        {"kind": "fixed_income_gp_per_tenday", "amount": 5},
        {"kind": "recurring_cost_gp_per_tenday", "amount": 3},
        {"kind": "business_roll_bonus", "amount": 2},
        {"kind": "valuation_bonus", "amount": 4},
        {"kind": "flag", "key": "bouncers"},
        {"kind": "flag", "key": "bouncers"},
        {"kind": "flag", "key": "insurance_basic"},
        {"kind": "typo_kind", "amount": 99},
    ]

    aggregated = aggregate_effects(effects)

    assert aggregated["fixed_income_gp_per_tenday"] == 15
    assert aggregated["recurring_cost_gp_per_tenday"] == 3
    assert aggregated["business_roll_bonus"] == 2
    assert aggregated["valuation_bonus"] == 4
    assert aggregated["flags"] == ["bouncers", "insurance_basic"]


def test_aggregate_effects_handles_nested_lists_and_junk():
    effects = [
        [
            {"kind": "fixed_income_gp_per_tenday", "amount": 7},
            "junk",
            None,
        ],
        None,
        42,
        {"kind": "recurring_cost_gp_per_tenday", "amount": -1},
    ]

    aggregated = aggregate_effects(effects)

    assert aggregated["fixed_income_gp_per_tenday"] == 7
    assert aggregated["recurring_cost_gp_per_tenday"] == 0


def test_business_check_total_sums_all_components():
    assert business_check_total(50, 10, 5, 2, 3) == 70


def test_business_check_total_none_roll():
    assert business_check_total(None, 10, 5, 2, 3) is None


def test_settle_tenday_net_profit_modest():
    result = settle_tenday_net(
        raw_table_gp=50,
        is_profit=True,
        condition="modest",
        fixed_income_gp_per_tenday=10,
        recurring_cost_gp_per_tenday=3,
        manual_adjustment_gp=-5,
    )

    assert result["profit_multiplier"] == 5
    assert result["loss_multiplier"] == 5
    assert result["business_component_gp"] == 250
    assert result["net_change_gp"] == 252


def test_settle_tenday_net_loss_squalid():
    result = settle_tenday_net(
        raw_table_gp=50,
        is_profit=False,
        condition="squalid",
        fixed_income_gp_per_tenday=10,
        recurring_cost_gp_per_tenday=3,
    )

    assert result["business_component_gp"] == -150
    assert result["net_change_gp"] == -143


def test_settle_tenday_net_breakeven_with_effects():
    result = settle_tenday_net(
        raw_table_gp=0,
        is_profit=True,
        condition="modest",
        fixed_income_gp_per_tenday=10,
        recurring_cost_gp_per_tenday=25,
    )

    assert result["business_component_gp"] == 0
    assert result["net_change_gp"] == -15


def test_settle_tenday_net_rejects_negative_raw():
    with pytest.raises(ValueError, match="non-negative"):
        settle_tenday_net(
            raw_table_gp=-1,
            is_profit=True,
            condition="modest",
            fixed_income_gp_per_tenday=0,
            recurring_cost_gp_per_tenday=0,
        )
