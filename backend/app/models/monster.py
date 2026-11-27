"""
This module contains the monster models.
"""

from typing import Any

from pydantic import field_validator

from ..core.model_base import ModelBase
from ..core.types import (
    Alignment,
    Armor,
    Condition,
    CreatureSize,
    DamageType,
    Language,
    SavingThrow,
    Skill,
)


class ArmorClass(ModelBase):
    ac: int
    type: Armor = Armor.NATURAL_ARMOR
    shield: bool = False


class HitPoints(ModelBase):
    average: int
    hit_dice: str


class Speed(ModelBase):
    walk: int | None = None
    fly: int | None = None
    swim: int | None = None
    burrow: int | None = None
    climb: int | None = None


class AbilityScores(ModelBase):
    strength: int
    dexterity: int
    constitution: int
    intelligence: int
    wisdom: int
    charisma: int


class SavingThrowModifier(ModelBase):
    saving_throw: SavingThrow
    modifier: int


class SkillModifier(ModelBase):
    skill: Skill
    modifier: int


class Senses(ModelBase):
    passive_perception: int
    darkvision: int | None = None


class Challenge(ModelBase):
    rating: float
    xp: float


class Description(ModelBase):
    title: str
    description: str


class MonsterSpell(ModelBase):
    name: str
    level: int = 0
    notes: str | None = None
    usage: str | None = "slot"  # slot | at_will | per_day
    per_day: int | None = None
    source: str | None = None
    external_id: str | None = None


class MonsterSpellcasting(ModelBase):
    ability: str | None = None
    save_dc: int | None = None
    attack_bonus: int | None = None
    # Index 0 = 1st level … 8 = 9th
    slots: list[int] | None = None
    spells: list[MonsterSpell] | None = []


# A monster model.
class Monster(ModelBase):
    name: str
    size: CreatureSize
    alignment: Alignment
    armor: ArmorClass
    hp: HitPoints
    speed: Speed

    ability_scores: AbilityScores | None = None

    saving_throws: list[SavingThrowModifier] | None = []
    skills: list[SkillModifier] | None = []
    damage_resistances: list[DamageType] | None = []
    damage_immunities: list[DamageType] | None = []
    condition_immunities: list[Condition] | None = []
    senses: Senses | None = None
    languages: list[Language] = []
    challenge: Challenge
    # Free-form habitat tags (e.g. forest, underdark) for encounter filtering.
    environments: list[str] | None = []

    descriptions: list[Description] | None = []
    actions: list[Description] | None = []
    reactions: list[Description] | None = []
    legendary_actions: list[Description] | None = []
    spellcasting: MonsterSpellcasting | None = None
    # Relative path under storage/monsters/images/ for table-hub art.
    image_path: str | None = None

    @field_validator("size", mode="before")
    @classmethod
    def normalize_size(cls, value: Any) -> Any:
        if isinstance(value, str):
            formatted_value = value.replace("_", " ").replace("-", " ").strip().lower()
            for e in CreatureSize:
                if (
                    e.value.lower() == formatted_value
                    or e.name.lower() == formatted_value
                ):
                    return e
        return value

    @field_validator("alignment", mode="before")
    @classmethod
    def normalize_alignment(cls, value: Any) -> Any:
        if isinstance(value, str):
            formatted_value = value.replace("_", " ").replace("-", " ").strip().lower()
            for e in Alignment:
                if (
                    e.value.lower() == formatted_value
                    or e.name.lower() == formatted_value
                ):
                    return e
        return value

    @field_validator("armor", mode="before")
    @classmethod
    def normalize_armor(cls, value: Any) -> Any:
        if (
            isinstance(value, dict)
            and "type" in value
            and isinstance(value["type"], str)
        ):
            formatted_value = (
                value["type"].replace("_", " ").replace("-", " ").strip().lower()
            )
            for e in Armor:
                if (
                    e.value.lower() == formatted_value
                    or e.name.lower() == formatted_value
                ):
                    value["type"] = e
        return value
