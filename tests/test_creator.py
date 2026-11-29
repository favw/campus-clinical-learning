"""Case creator: POST /cases/draft/synthea with a fake Synthea record and a fake LLM that answers per call."""

import json
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from subprocess import TimeoutExpired

import pytest
from fastapi.testclient import TestClient

from backend.app.main import app
from backend.app.patient import creator, llm
from backend.app.patient.creator import SEES_DIAGNOSIS, medical_hits
from backend.app.patient.llm import get_generate_llm, get_llm
from backend.app.patient.loader import load_case
from gen_pat import case_stub

client = TestClient(app)

PROFILE = {
    "disease": "type_2_diabetes",
    "age": 58,
    "sex": "male",
    "name": " Robin Example ",
    "occupation": "Teacher",
    "persona_axes": {
        "personality_primary": "overly_positive",
        "personality_secondary": None,
        "recall": "high",
    },
    "start_emotion": "guarded",
}
RECORD = {
    "name": "Synthea Name",
    "age": 58,
    "sex": "male",
    "matched_diagnosis": "Diabetes mellitus type 2 (disorder)",
    "interview_date": "2019-04-02",
    "conditions": [{"description": "Essential hypertension (disorder)", "start": "2014-01-01", "stop": ""}],
    "prescriptions": [
        {
            "description": "lisinopril 10 MG Oral Tablet",
            "start": "2015-01-01",
            "stop": "",
            "reason": "Essential hypertension (disorder)",
        }
    ],
    "allergies": [],
    "procedures": [],
    "smoking_status": "Smokes tobacco daily (finding)",
}
CODE_FACT_IDS = ["pmh_high_blood_pressure", "med_lisinopril", "all_none", "soc_smoking"]


def fact(fid: str, **extra) -> dict:
    return {
        "id": fid,
        "topic": fid,
        "truth": f"truth {fid}",
        "lay_answer": f"answer {fid}",
        "downplayed_answer": None,
        "delivery": None,
        "reveal": "on_ask",
        **extra,
    }


ANSWERS = {
    "case_core": {
        "family": "Married to Sue, 55; their daughter Kim, 30, lives in Leeds.",
        "life_story": "Grew up in Hull and has taught maths at the same school since 1990.",
    },
    "case_person": {
        "situation": {
            "setting": "You sit in a small room at Elm Street Clinic.",
            "arrival": "You came by bus.",
            "companion": "You came alone.",
            "time_pressure": "You have a class at two.",
            "wants_from_visit": "You want to get back to work.",
        },
        "biography_anchors": [
            {"memory": "At 21 you ran the Hull marathon.", "why_it_matters": "You like to finish things."},
            {"memory": "In 2001 Kim was born in Leeds.", "why_it_matters": "She is your pride."},
        ],
        "attitude_to_illness": {
            "past_experiences": "You rarely see a doctor.",
            "fears": "Being a burden.",
            "health_knowledge": "You know very little.",
        },
        "conversation_behavior": {
            "open_questions": "One cheerful sentence.",
            "closed_questions": "Yes or no, with a joke.",
            "quirks": ["Calls everyone 'mate'", "Taps the table"],
        },
    },
    "case_persona": {
        "title": "Always thirsty - the optimist",
        "personality": {"speech_style": "Upbeat, short sentences.", "humor": "Puns."},
        "ice": {
            "ideas": "Just the heat.",
            "concerns": "Missing school trips.",
            "expectations": "A quick fix.",
        },
    },
    "case_acting": {
        "emotions": {
            "triggers": [
                {"when": "the student is rude", "effect": "he goes quiet"},
                {"when": "the student gives frightening news", "effect": "he jokes, then asks"},
                {"when": "the student is warm", "effect": "he opens up"},
            ]
        },
        "rules": ["Keep answers short.", "Joke before serious answers.", "Never name an illness."],
        "voice": {"openai_voice": "ash", "base_instructions": "Cheerful male voice.", "speed": 1.0},
    },
    "case_facts_complaint": {
        "facts": [fact("cc_character"), fact("cc_onset")],
        "chief_complaint": {
            "lay_phrasing": "Always thirsty",
            "opening_line": "I can't stop drinking water, doc.",
        },
    },
    "case_facts_symptoms": {"facts": [fact("assoc_tired"), fact("neg_weight")]},
    "case_facts_family_social": {"facts": [fact("fam_father"), fact("soc_alcohol")]},
}


class CreatorLLM:
    """Answers each creator call by its schema name; a queued answer is used first (for retries)."""

    def __init__(self, **queued: list[dict]):
        self.queued = {name: list(answers) for name, answers in queued.items()}
        self.calls: list[tuple[str, list[dict], dict]] = []

    def complete_json(self, messages: list[dict], schema: dict, name: str) -> dict:
        self.calls.append((name, messages, schema))
        if self.queued.get(name):
            return self.queued[name].pop(0)
        answer = deepcopy(ANSWERS[name])
        if name == "case_core" and "occupation" in schema["properties"]:
            answer["occupation"] = "Bus driver"
        return answer

    def calls_to(self, name: str) -> list[tuple[list[dict], dict]]:
        return [(m, s) for n, m, s in self.calls if n == name]


@pytest.fixture
def fake(monkeypatch):
    def install(**queued) -> CreatorLLM:
        model = CreatorLLM(**queued)
        app.dependency_overrides[get_generate_llm] = lambda: model
        app.dependency_overrides[get_llm] = lambda: model
        return model

    monkeypatch.setattr(case_stub, "generate_brief", lambda *a, **kw: {"record_facts": deepcopy(RECORD)})
    yield install
    app.dependency_overrides.clear()


def draft(profile: dict = PROFILE):
    return client.post("/cases/draft/synthea", json=profile)


# ---------- the merged case ----------


def test_hypertension_drafts_a_first_presentation(fake, monkeypatch):
    diagnosis = "Essential hypertension (disorder)"
    opening = "They said my blood pressure was high at a check."
    model = fake(case_facts_complaint=[{
        "chief_complaint": {"lay_phrasing": "High reading at a check", "opening_line": opening},
        "facts": [],
    }])

    def generate(age, sex, condition, *, codes, at_appendicitis_onset, minimum_age, fallback_age):
        assert (age, sex, condition, codes) == (58, "male", "High blood pressure", ("59621000",))
        assert not at_appendicitis_onset
        assert (minimum_age, fallback_age) == (18, 55)
        return {"record_facts": {**RECORD, "matched_diagnosis": diagnosis, "conditions": [], "prescriptions": []}}

    monkeypatch.setattr(case_stub, "generate_brief", generate)
    response = draft({**PROFILE, "disease": "hypertension"})
    assert response.status_code == 200, response.text
    case = response.json()
    assert case["synthea"]["disease"] == "hypertension"
    assert case["hidden_diagnosis"] == diagnosis
    assert case["chief_complaint"]["opening_line"] == opening
    assert "The patient feels well" in model.calls_to("case_facts_complaint")[0][0][0]["content"]
    assert "Do not add associated symptoms" in model.calls_to("case_facts_symptoms")[0][0][0]["content"]


def test_draft_merges_fixed_data_llm_parts_and_code_facts(fake):
    fake()
    r = draft()
    assert r.status_code == 200, r.text
    case = r.json()
    assert case["patient"] == {
        "name": "Robin Example",
        "age": 58,
        "sex": "male",
        "occupation": "Teacher",
        "family": ANSWERS["case_core"]["family"],
        "life_story": ANSWERS["case_core"]["life_story"],
    }
    assert case["hidden_diagnosis"] == "Diabetes mellitus type 2 (disorder)"
    assert case["persona_axes"] == PROFILE["persona_axes"] and case["start_emotion"] == "guarded"
    assert case["synthea"] == {
        "disease": "type_2_diabetes",
        "record_facts": {**RECORD, "conditions": [{**RECORD["conditions"][0], "reason": None}]},
    }
    ids = [f["id"] for f in case["facts"]]
    assert ids == [
        "cc_character",
        "cc_onset",
        "assoc_tired",
        "neg_weight",
        *CODE_FACT_IDS,
        "fam_father",
        "soc_alcohol",
    ]


def test_code_built_facts_are_unchanged(fake):
    fake()
    facts = {f["id"]: f for f in draft().json()["facts"]}
    assert facts["pmh_high_blood_pressure"]["lay_answer"] == "High blood pressure, since 2014."
    assert facts["med_lisinopril"]["lay_answer"] == "A tablet called lisinopril, 10 milligrams, since 2015."
    assert facts["soc_smoking"]["downplayed_answer"] == "Now and then."  # overly_positive daily smoker


def test_empty_name_and_occupation_come_from_synthea_and_the_core_call(fake):
    model = fake()
    case = draft({**PROFILE, "name": "", "occupation": ""}).json()
    assert (case["patient"]["name"], case["patient"]["occupation"]) == ("Synthea Name", "Bus driver")
    assert "occupation" in model.calls_to("case_core")[0][1]["properties"]


def test_saved_draft_is_a_valid_case_file(fake, tmp_path, monkeypatch):
    from backend.app.patient import loader

    fake()
    case = draft().json()
    monkeypatch.setattr(loader, "CASES_DIR", tmp_path)
    r = client.post("/cases", json={"case": case})
    assert r.status_code == 201, r.text
    assert json.loads((tmp_path / "robin_example.json").read_text(encoding="utf-8")) == {
        **case,
        "id": "robin_example",
    }
    assert load_case("robin_example").facts[4].id == "pmh_high_blood_pressure"


# ---------- what each call sees and may write ----------


def test_every_call_gets_the_fixed_data_and_the_record_facts(fake):
    model = fake()
    draft()
    assert len(model.calls) == 7
    for name, messages, _ in model.calls:
        system = messages[0]["content"]
        assert "# Fixed patient data (follow exactly, never contradict)" in system, name
        for value in [
            '"Robin Example"',
            '"overly_positive"',
            '"guarded"',
            '"interview_year": 2019',
            "High blood pressure, since 2014.",
            "A tablet called lisinopril",
        ]:
            assert value in system, (name, value)
        assert messages[-1] == {"role": "user", "content": "Create the patient from the fixed data."}


def test_chief_complaint_comes_from_the_call_that_knows_the_diagnosis(fake):
    model = fake()
    case = draft().json()
    assert case["chief_complaint"] == ANSWERS["case_facts_complaint"]["chief_complaint"]
    assert "chief_complaint" in model.calls_to("case_facts_complaint")[0][1]["properties"]
    assert "chief_complaint" not in model.calls_to("case_persona")[0][1]["properties"]


def test_later_calls_see_the_complaint_in_lay_words_only(fake):
    model = fake()
    draft()
    for name, messages, _ in model.calls:
        system = messages[0]["content"]
        first_round = name in ("case_core", "case_facts_complaint")
        assert ("# The complaint (fixed" in system) != first_round, name
        if not first_round:
            assert "I can't stop drinking water, doc." in system and "answer cc_onset" in system, name
            assert "truth cc_onset" not in system, name  # clinical background could name the diagnosis


def test_complaint_call_runs_before_the_second_round(fake):
    model = fake()
    draft()
    order = [name for name, _, _ in model.calls]
    later = [n for n in order if n not in ("case_core", "case_facts_complaint")]
    assert all(order.index("case_facts_complaint") < order.index(n) for n in later)
    assert all(order.index("case_core") < order.index(n) for n in later)


def test_hidden_diagnosis_only_in_core_and_fact_calls(fake):
    model = fake()
    draft()
    for name, messages, _ in model.calls:
        sees = "Diabetes mellitus type 2" in messages[0]["content"]
        assert sees == (name.removeprefix("case_") in SEES_DIAGNOSIS), name


def property_names(schema) -> set[str]:
    names = set()
    if isinstance(schema, dict):
        names |= set(schema.get("properties", {}))
        for v in schema.values():
            names |= property_names(v)
    elif isinstance(schema, list):
        for v in schema:
            names |= property_names(v)
    return names


def test_no_call_schema_contains_a_fixed_field(fake):
    model = fake()
    draft()
    fixed = {
        "hidden_diagnosis",
        "name",
        "age",
        "sex",
        "occupation",
        "persona_axes",
        "start_emotion",
        "synthea",
        "avatar",
        "schema_version",
    }
    for name, _, schema in model.calls:
        assert not property_names(schema) & fixed, name


def test_acting_voice_is_one_of_the_live_voices(fake):
    model = fake()
    draft()
    schema = model.calls_to("case_acting")[0][1]
    voice = schema["$defs"]["VoiceDraft"]["properties"]["openai_voice"]
    assert voice["enum"] == ["alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"]


# ---------- validation ----------


def with_person(**changes) -> dict:
    person = deepcopy(ANSWERS["case_person"])
    person["situation"].update(changes)
    return person


def test_medical_content_is_retried_once_with_the_violation(fake):
    model = fake(case_person=[with_person(arrival="You took your tablet and came.")])
    r = draft()
    assert r.status_code == 200, r.text
    first, retry = model.calls_to("case_person")
    assert retry[0][-1] == {
        "role": "system",
        "content": "Your text mentions situation.arrival: 'tablet'. Remove all medical content from these fields.",
    }
    assert r.json()["situation"]["arrival"] == "You came by bus."


def test_medical_content_twice_is_a_clear_502(fake):
    bad = with_person(arrival="You came after your blood test.")
    fake(case_person=[bad, bad])
    r = draft()
    assert r.status_code == 502
    assert (
        r.json()["detail"]
        == "The draft has medical content outside the facts: situation.arrival: 'blood test'. Create the patient again."
    )


def test_medical_title_is_caught(fake):
    persona = {**deepcopy(ANSWERS["case_persona"]), "title": "Type 2 diabetes - the optimist"}
    model = fake(case_persona=[persona])
    draft()
    assert len(model.calls_to("case_persona")) == 2


@pytest.mark.parametrize(
    ("text", "hits"),
    [
        ("He scanned the room and ate a Pillsbury roll.", []),  # whole words only
        (
            "After the operation at work he had an operation on his knee.",
            ["situation.arrival: 'had an operation'"],
        ),
        ("She takes Pills and Tablets.", ["situation.arrival: 'Pills'", "situation.arrival: 'Tablets'"]),
    ],
)
def test_medical_terms_match_whole_words_and_phrases(text, hits):
    assert medical_hits("person", {"situation": {"arrival": text}}) == hits


def test_fact_calls_and_ice_are_not_word_checked():
    assert medical_hits("facts_complaint", {"facts": [fact("cc_x", lay_answer="my tablets")]}) == []
    assert medical_hits("persona", {"ice": {"ideas": "Maybe diabetes like Dad."}}) == []


def test_draft_retries_the_part_that_returns_an_invalid_fact_id(fake):
    bad_id = "symptom_current_well_being"
    good_id = "neg_current_well_being"
    model = fake(case_facts_symptoms=[{"facts": [fact(bad_id)]}, {"facts": [fact(good_id)]}])

    response = draft({**PROFILE, "disease": "hypertension"})

    assert response.status_code == 200, response.text
    fact_ids = {entry["id"] for entry in response.json()["facts"]}
    assert good_id in fact_ids and bad_id not in fact_ids
    assert len(model.calls_to("case_facts_symptoms")) == 2
    assert len(model.calls_to("case_facts_complaint")) == 1
    retry_messages, _ = model.calls_to("case_facts_symptoms")[1]
    assert bad_id in retry_messages[-1]["content"]
    assert good_id in retry_messages[-1]["content"]


@pytest.mark.parametrize(
    ("call", "facts", "detail"),
    [
        (
            "case_facts_symptoms",
            [fact("cc_x")],
            "facts_symptoms returned fact 'cc_x'; only assoc_/neg_ facts are allowed there",
        ),
        (
            "case_facts_family_social",
            [fact("soc_smoking")],
            "facts_family_social returned fact 'soc_smoking'; only fam_/soc_ facts are allowed there",
        ),
        (
            "case_facts_complaint",
            [fact("cc_x"), fact("cc_x")],
            "duplicate fact id 'cc_x' (from facts_complaint and facts_complaint)",
        ),
    ],
)
def test_wrong_prefix_and_duplicate_ids_fail_clearly(fake, call, facts, detail):
    fake(**{call: [{**ANSWERS[call], "facts": facts}] * 2})
    r = draft()
    assert (r.status_code, r.json()["detail"]) == (502, detail)


def test_missing_chief_complaint_is_a_clear_502(fake):
    fake(case_facts_complaint=[{"facts": [fact("cc_character")]}])
    r = draft()
    assert r.status_code == 502 and r.json()["detail"].startswith("facts_complaint returned an invalid draft")


def test_invalid_llm_output_is_a_502_and_nothing_is_saved(fake):
    person = deepcopy(ANSWERS["case_person"])
    person["biography_anchors"] = person["biography_anchors"][:1]  # needs 2 to 5
    fake(case_person=[person])
    r = draft()
    assert r.status_code == 502 and "biography_anchors" in r.json()["detail"]


@pytest.mark.parametrize(
    ("error", "status"),
    [(ValueError("No match"), 422), (TimeoutExpired("java", 120), 504), (FileNotFoundError(), 503)],
)
def test_synthea_failure_skips_drafting(fake, monkeypatch, error, status):
    model = fake()

    def fail(*args, **kwargs):
        raise error

    monkeypatch.setattr(case_stub, "generate_brief", fail)
    assert draft().status_code == status
    assert not model.calls


def test_old_free_text_draft_is_gone():
    assert client.post("/cases/draft", json={"description": "a patient with angina"}).status_code in (
        404,
        405,
    )


def test_save_case_never_overwrites(tmp_path, monkeypatch):
    from backend.app.patient import loader

    case = load_case("fixture_patient").model_dump(mode="json")
    monkeypatch.setattr(loader, "CASES_DIR", tmp_path)
    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: client.post("/cases", json={"case": case}), range(2)))
    assert {r.json()["id"] for r in responses} == {"alex_morgan", "alex_morgan_2"}
    assert all("facts" not in r.json() for r in responses)


# ---------- model config ----------


@pytest.mark.parametrize(
    ("env", "model", "base_url"),
    [
        ({"CHAT_MODEL": "chat-m"}, "chat-m", "https://api.openai.com/v1/"),
        (
            {"CHAT_MODEL": "chat-m", "GENERATE_MODEL": "gen-m", "GENERATE_BASE_URL": "http://gen.test/v1"},
            "gen-m",
            "http://gen.test/v1/",
        ),
        ({}, llm.DEFAULT_MODEL, "https://api.openai.com/v1/"),
    ],
)
def test_generate_model_falls_back_to_chat_settings(monkeypatch, env, model, base_url):
    for key in ("CHAT_MODEL", "GENERATE_MODEL", "GENERATE_BASE_URL", "OPENAI_BASE_URL"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("OPENAI_API_KEY", "test-key")
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    generator = llm.get_generate_llm.__wrapped__()
    assert (generator.model, str(generator.client.base_url), generator.max_tokens) == (model, base_url, None)


def test_creator_module_has_no_example_case():
    assert not hasattr(creator, "EXAMPLE_CASE")
