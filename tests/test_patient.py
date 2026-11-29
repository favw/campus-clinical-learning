import json
from pathlib import Path
from typing import get_args

import pytest
from jinja2 import UndefinedError
from pydantic import ValidationError

from backend.app.api.models import Emotion
from backend.app.patient import loader
from backend.app.patient.loader import CaseError, list_cases, load_case
from backend.app.patient.prompt import TEMPLATE, build_instructions, build_voice_config, facts_by_reveal
from backend.app.patient.schema import CaseFile, PersonalityType, Recall
from backend.app.prompts.render import render

FIXTURE_ID = "fixture_patient"  # tests/fixtures/cases, see conftest.py

REAL_CASES = Path(loader.__file__).resolve().parents[3] / "cases"
SECTIONS = [
    "# Right now",
    "# Who you are",
    "# How you talk",
    "# Who leads",
    "# How you feel",
    "Like any real person",
    "# What you believe",
    "# What you know",
    "# Rules",
]


@pytest.fixture
def case() -> CaseFile:
    return load_case(FIXTURE_ID)


def variant(case: CaseFile, **changes) -> CaseFile:
    return CaseFile.model_validate({**case.model_dump(), **changes})


def render_dict(data: dict, mode: str = "text") -> str:
    # Render without pydantic, so invalid values reach the template
    facts = CaseFile.model_validate(load_case(FIXTURE_ID).model_dump()).facts
    return render(
        TEMPLATE,
        case=data,
        mode=mode,
        emotions=[e.value for e in Emotion],
        facts_by_reveal=facts_by_reveal(facts),
    )


# ---------- schema ----------


def test_fixture_case_is_listed_and_validates():
    assert list_cases() == [FIXTURE_ID]
    assert load_case(FIXTURE_ID).id == FIXTURE_ID


@pytest.mark.parametrize("path", sorted(REAL_CASES.glob("*.json")), ids=lambda p: p.stem)
def test_real_case_files_validate(path):
    assert CaseFile.model_validate_json(path.read_text(encoding="utf-8")).id == path.stem


@pytest.mark.parametrize(
    "field",
    [
        "persona_axes",
        "start_emotion",
        "situation",
        "biography_anchors",
        "attitude_to_illness",
        "conversation_behavior",
        "emotions",
    ],
)
def test_schema_rejects_missing_field(case, field):
    data = case.model_dump()
    del data[field]
    with pytest.raises(ValidationError, match=field):
        CaseFile.model_validate(data)


@pytest.mark.parametrize(
    "where, key",
    [
        (None, "big_five"),
        ("personality", "coping_style"),
        ("personality", "quirks"),
        ("emotions", "baseline"),
    ],
)
def test_schema_rejects_removed_and_extra_fields(case, where, key):
    data = case.model_dump()
    (data[where] if where else data)[key] = "x"
    with pytest.raises(ValidationError, match=key):
        CaseFile.model_validate(data)


def test_secondary_personality_must_differ(case):
    axes = {"personality_primary": "verbose", "personality_secondary": "verbose", "recall": "high"}
    with pytest.raises(ValidationError, match="must differ"):
        variant(case, persona_axes=axes)


@pytest.mark.parametrize("n", [1, 6])
def test_biography_anchors_need_two_to_five(case, n):
    with pytest.raises(ValidationError, match="biography_anchors"):
        variant(case, biography_anchors=[{"memory": "m", "why_it_matters": "w"}] * n)


# ---------- template ----------


@pytest.mark.parametrize("mode", ["text", "voice"])
def test_sections_in_order(case, mode):
    text = build_instructions(case, mode)
    assert text.startswith(f"You are {case.patient.name}, a real patient")
    positions = [text.index(s) for s in SECTIONS]
    assert positions == sorted(positions)
    assert ("# Reply format" in text) == (mode == "text")
    if mode == "text":
        assert text.index("# Reply format") > positions[-1]


def test_voice_prompt_is_prefix_of_text_prompt(case):
    # Caching: everything before the reply format section is identical in both modes
    assert build_instructions(case, "text").startswith(build_instructions(case, "voice"))


@pytest.mark.parametrize("mode", ["text", "voice"])
def test_instructions_never_leak_hidden_info(case, mode):
    text = build_instructions(case, mode)
    hidden = [
        case.hidden_diagnosis,
        case.voice.openai_voice,
        case.voice.base_instructions,
        case.avatar.face_id,
        case.synthea.record_facts.matched_diagnosis,
    ]
    for value in hidden:
        assert value not in text


def test_instructions_render_new_fields(case):
    text = build_instructions(case)
    for value in [
        *case.situation.model_dump().values(),
        case.conversation_behavior.open_questions,
        case.conversation_behavior.closed_questions,
        *case.conversation_behavior.quirks,
        *case.attitude_to_illness.model_dump().values(),
    ]:
        assert value in text
    for a in case.biography_anchors:
        assert f"{a.memory} {a.why_it_matters}" in text
    assert f"You start this conversation {case.start_emotion} (holding back:" in text


def test_instructions_contain_every_fact(case):
    text = build_instructions(case)
    for fact in case.facts:
        assert f"(id: {fact.id})" in text
        assert fact.lay_answer in text, fact.id
        if fact.downplayed_answer:
            assert fact.downplayed_answer in text, fact.id


def test_new_medical_and_personal_detail_rules(case):
    text = build_instructions(case)
    assert "Medical facts are a closed list" in text
    assert "Once said, they are fixed for the rest of the conversation." in text
    assert "Never invent symptoms" not in text


@pytest.mark.parametrize("mode", ["text", "voice"])
def test_no_repeat_and_after_bad_news_rules(case, mode):
    text = build_instructions(case, mode)
    assert "Never repeat a sentence you have already said." in text
    assert "After frightening news you stay shaken for the next few replies" in text
    assert text.index("you are shocked and frightened") < text.index("After frightening news")


def test_every_axis_value_has_its_own_behavior(case):
    manners = {
        build_instructions(variant(case, persona_axes={"personality_primary": p, "recall": "high"}))
        .split("Your manner: ")[1]
        .split("\n")[0]
        for p in get_args(PersonalityType)
    }
    memories = {
        build_instructions(variant(case, persona_axes={"personality_primary": "neutral", "recall": r}))
        .split("Your memory: ")[1]
        .split("\n")[0]
        for r in get_args(Recall)
    }
    assert len(manners) == len(get_args(PersonalityType))
    assert len(memories) == len(get_args(Recall))


def test_secondary_personality_rendered_after_primary(case):
    both = build_instructions(case)
    assert both.index("Your manner: You want to get this over with") < both.index(
        "Sometimes also: You question why"
    )
    assert "The first side of you is stronger" in both
    single = build_instructions(
        variant(case, persona_axes={"personality_primary": "impatient", "recall": "low"})
    )
    assert "Sometimes also:" not in single


@pytest.mark.parametrize("axis, value", [("personality_primary", "bored"), ("recall", "medium")])
def test_unknown_axis_value_fails_render(case, axis, value):
    data = case.model_dump()
    data["persona_axes"][axis] = value
    with pytest.raises(UndefinedError, match=value):
        render_dict(data)


def test_emotion_label_without_description_fails(case):
    with pytest.raises(UndefinedError, match="bored"):
        render(
            TEMPLATE,
            mode="text",
            emotions=[*(e.value for e in Emotion), "bored"],
            case=case,
            facts_by_reveal=[],
        )


def test_missing_field_raises_on_render(case):
    data = case.model_dump()
    del data["chief_complaint"]
    with pytest.raises(UndefinedError, match="chief_complaint"):
        render_dict(data)


def test_missing_template_variable_raises(case):
    with pytest.raises(UndefinedError):
        render(TEMPLATE, case=case)


def test_build_instructions_is_deterministic(case):
    fresh = CaseFile.model_validate(case.model_dump())
    assert build_instructions(case) == build_instructions(case) == build_instructions(fresh)


def test_build_voice_config(case):
    assert build_voice_config(case) == {
        "voice": case.voice.openai_voice,
        "instructions": case.voice.base_instructions,
        "speed": case.voice.speed,
    }


# ---------- loader ----------


def test_unknown_case_raises_clear_error():
    with pytest.raises(CaseError, match="does_not_exist"):
        load_case("does_not_exist")


def _write_variant(tmp_path: Path, monkeypatch, name: str, mutate) -> str:
    data = json.loads((loader.CASES_DIR / f"{FIXTURE_ID}.json").read_text(encoding="utf-8"))
    mutate(data)
    (tmp_path / f"{name}.json").write_text(json.dumps(data), encoding="utf-8")
    monkeypatch.setattr(loader, "CASES_DIR", tmp_path)
    loader.load_case.cache_clear()
    return name


def test_id_must_match_file_stem(tmp_path, monkeypatch):
    name = _write_variant(tmp_path, monkeypatch, "renamed", lambda d: None)
    with pytest.raises(CaseError, match="renamed.json.*id"):
        load_case(name)


def test_duplicate_fact_ids_rejected(tmp_path, monkeypatch):
    def dup(d):
        d["id"] = "dup"
        d["facts"][1]["id"] = d["facts"][0]["id"]

    with pytest.raises(CaseError, match="dup.json.*cc_character"):
        load_case(_write_variant(tmp_path, monkeypatch, "dup", dup))


def test_validation_error_names_file_and_field(tmp_path, monkeypatch):
    def bad(d):
        d["id"] = "bad"
        d["facts"][3]["reveal"] = "sometimes"

    with pytest.raises(CaseError, match=r"bad\.json.*facts\.3\.reveal"):
        load_case(_write_variant(tmp_path, monkeypatch, "bad", bad))


def test_extra_fields_forbidden(tmp_path, monkeypatch):
    def extra(d):
        d["id"] = "extra"
        d["patient"]["nickname"] = "Tommy"

    with pytest.raises(CaseError, match=r"extra\.json.*patient\.nickname"):
        load_case(_write_variant(tmp_path, monkeypatch, "extra", extra))


# ---------- one turn ----------


def test_last_patient_mood_is_sent_before_new_message(case):
    from backend.app.api.models import Turn
    from backend.app.patient.engine import build_messages

    turns = [
        Turn(id=1, role="student", text="Hi"),
        Turn(id=2, role="patient", text="Hello", emotion=Emotion.ANXIOUS),
        Turn(id=3, role="student", text="How are you?"),
        Turn(id=4, role="patient", text="Better", emotion=Emotion.REASSURED),
    ]
    msgs = build_messages(case, turns, "Do you smoke?")
    assert msgs[-2] == {"role": "system", "content": "Your mood after your last reply: reassured."}
    assert all("mood" not in m["content"] for m in msgs[1:-2])  # history text unchanged
    assert len(build_messages(case, turns[:1], "x")) == 3  # no mood yet -> no extra message
