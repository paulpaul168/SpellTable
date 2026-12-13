"""Turn-order rules for the player table hub (scene_service)."""

import pytest

from app.services.scene_service import apply_turn_change, resolve_turn_target


def _entry(entry_id: str, **flags) -> dict:
    return {"id": entry_id, **flags}


CASES = [
    ([], "next_turn", None),
    ("not a list", "next_turn", None),
    ([_entry("a", isKilled=True)], "next_turn", None),
    ([_entry("a"), _entry("b"), _entry("c")], "next_turn", "a"),
    ([_entry("a"), _entry("b"), _entry("c")], "prev_turn", "c"),
    ([_entry("a", isCurrentTurn=True), _entry("b"), _entry("c")], "next_turn", "b"),
    ([_entry("a"), _entry("b", isCurrentTurn=True), _entry("c")], "prev_turn", "a"),
    (
        [_entry("a", isCurrentTurn=True), _entry("b"), _entry("c")],
        "prev_turn",
        "c",
    ),
    ([_entry("a"), _entry("b", isCurrentTurn=True), _entry("c")], "next_turn", "c"),
    (
        [_entry("a", isKilled=True, isCurrentTurn=True), _entry("b")],
        "next_turn",
        "b",
    ),
    ([_entry(""), _entry("b")], "next_turn", None),
]


@pytest.mark.parametrize("entries,action,expected", CASES)
def test_resolve_turn_target(entries, action, expected):
    assert resolve_turn_target(entries, action) == expected


def test_apply_turn_change_marks_current_and_clears_others():
    entries = [
        {"id": "a", "isCurrentTurn": True, "mapPosition": {"x": 1}},
        {"id": "b", "mapPosition": {"x": 2}},
    ]

    updated = apply_turn_change(entries, "b")

    assert updated[0]["isCurrentTurn"] is False
    assert updated[0]["turnMovementPath"] is None
    assert updated[1]["isCurrentTurn"] is True
    assert updated[1]["turnMovementPath"] == [{"x": 2}]
    # the input list must stay untouched
    assert entries[0]["isCurrentTurn"] is True
    assert "turnMovementPath" not in entries[0]


def test_apply_turn_change_never_marks_killed():
    entries = [{"id": "a", "isKilled": True}]

    updated = apply_turn_change(entries, "a")

    assert updated[0]["isCurrentTurn"] is False


def test_apply_turn_change_without_map_position():
    entries = [{"id": "a"}]

    updated = apply_turn_change(entries, "a")

    assert updated[0]["isCurrentTurn"] is True
    assert updated[0]["turnMovementPath"] is None
