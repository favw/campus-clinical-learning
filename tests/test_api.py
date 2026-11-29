import pytest
from fastapi.testclient import TestClient

from backend.app.api.models import Emotion
from backend.app.main import app
from backend.app.patient.engine import reply_schema
from backend.app.patient.llm import LLMError, get_generate_llm, get_llm
from backend.app.patient.loader import list_cases, load_case
from backend.app.patient.prompt import build_instructions


@pytest.fixture(scope="module")
def client() -> TestClient:
    return TestClient(app)


def test_get_cases_lists_every_case(client):
    r = client.get("/cases")
    assert r.status_code == 200
    assert [c["id"] for c in r.json()] == list_cases()


def test_get_cases_shape(client):
    tom = next(c for c in client.get("/cases").json() if c["id"] == "fixture_patient")
    assert tom["patient_name"] == "Alex Morgan"
    assert tom["start_emotion"] == load_case("fixture_patient").start_emotion.value
    assert tom["voice"] == {
        "voice": "FIXTURE-VOICE",
        "instructions": load_case("fixture_patient").voice.base_instructions,
        "speed": 1.0,
    }
    assert tom["avatar"] == {"provider": "simli", "face_id": load_case("fixture_patient").avatar.face_id}


def test_get_cases_never_leaks_hidden_info(client):
    body = client.get("/cases").text
    for case_id in list_cases():
        case = load_case(case_id)
        assert case.hidden_diagnosis not in body
        for fact in case.facts:
            assert fact.truth not in body, fact.id
            assert fact.lay_answer not in body, fact.id


def test_cors_allows_frontend(client):
    r = client.get("/cases", headers={"Origin": "http://localhost:5173"})
    assert r.headers["access-control-allow-origin"] == "http://localhost:5173"


# ---------- POST /sessions/{case_id}/message (fake LLM, no API key) ----------


class FakeLLM:
    def __init__(self, answer: dict | Exception):
        self.answer = answer
        self.calls: list[tuple[list[dict], dict]] = []

    def complete_json(self, messages: list[dict], schema: dict, name: str) -> dict:
        self.calls.append((messages, schema))
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


@pytest.fixture
def fake_llm():
    def install(answer: dict | Exception) -> FakeLLM:
        fake = FakeLLM(answer)
        app.dependency_overrides[get_llm] = lambda: fake
        app.dependency_overrides[get_generate_llm] = lambda: fake
        return fake

    yield install
    app.dependency_overrides.clear()


def reply(**overrides) -> dict:
    return {
        "reply": "Now and then.",
        "current_emotion": "guarded",
        "revealed_fact_ids": [],
        "deflected_fact_ids": ["soc_smoking"],
        **overrides,
    }


BODY = {
    "turns": [
        {"id": 1, "role": "student", "text": "What brings you in?"},
        {"id": 2, "role": "patient", "text": "Honestly, it's probably nothing."},
    ],
    "message": "Do you smoke?",
}


def test_message_returns_patient_reply(client, fake_llm):
    fake_llm(reply())
    r = client.post("/sessions/fixture_patient/message", json=BODY)
    assert r.status_code == 200
    assert r.json() == reply()


def test_message_builds_prompt_and_history(client, fake_llm):
    fake = fake_llm(reply())
    client.post("/sessions/fixture_patient/message", json=BODY)
    messages, schema = fake.calls[0]
    case = load_case("fixture_patient")
    assert messages[0] == {"role": "system", "content": build_instructions(case)}
    assert [(m["role"], m["content"]) for m in messages[1:]] == [
        ("user", "What brings you in?"),
        ("assistant", "Honestly, it's probably nothing."),
        ("user", "Do you smoke?"),
    ]
    assert schema["properties"]["revealed_fact_ids"]["items"]["enum"] == [f.id for f in case.facts]


def test_message_cleans_fact_ids(client, fake_llm):
    fake_llm(
        reply(
            revealed_fact_ids=["soc_smoking", "soc_smoking"], deflected_fact_ids=["soc_smoking", "allergies"]
        )
    )
    data = client.post("/sessions/fixture_patient/message", json=BODY).json()
    assert data["revealed_fact_ids"] == ["soc_smoking"]
    assert data["deflected_fact_ids"] == ["allergies"]


def test_message_unknown_case_is_404(client, fake_llm):
    fake_llm(reply())
    assert client.post("/sessions/nope/message", json=BODY).status_code == 404


def test_message_unknown_case_is_404_even_without_llm(client):
    def no_llm():
        raise LLMError("OPENAI_API_KEY is not set")

    app.dependency_overrides[get_llm] = no_llm
    try:
        assert client.post("/sessions/nope/message", json=BODY).status_code == 404
    finally:
        app.dependency_overrides.clear()


def test_message_empty_is_422(client, fake_llm):
    fake_llm(reply())
    assert client.post("/sessions/fixture_patient/message", json={**BODY, "message": ""}).status_code == 422


@pytest.mark.parametrize("answer", [LLMError("boom"), reply(current_emotion="sad"), reply(reply="  ")])
def test_message_llm_failure_is_502(client, fake_llm, answer):
    fake_llm(answer)
    r = client.post("/sessions/fixture_patient/message", json=BODY)
    assert r.status_code == 502
    assert r.json()["detail"]


FEEDBACK_BODY = {
    "turns": [
        {"id": 1, "role": "student", "text": "What brings you in?"},
        {"id": 2, "role": "patient", "text": "A tight feeling.", "revealed_fact_ids": ["cc_character"]},
        {"id": 3, "role": "student", "text": "Do you smoke?"},
        {"id": 4, "role": "patient", "text": "Now and then.", "deflected_fact_ids": ["soc_smoking"]},
    ],
    "reasoning": {"assessment": "Probably angina", "next_question": "Family history?"},
}


def grader_answer(**overrides) -> dict:
    return {
        "communication": [
            {"skill": "open_questions", "status": "pass", "evidence_turn_id": 1, "note": "Good open start."},
            {"skill": "empathy", "status": "flag", "evidence_turn_id": 99, "note": "No empathy."},
        ],
        "takeaways": [{"text": "Ask about smoking again.", "evidence_turn_id": 4}] * 4,
        "reasoning_feedback": "Right direction.",
        **overrides,
    }


def test_feedback_history_checklist_from_fact_ids(client, fake_llm):
    fake_llm(grader_answer())
    r = client.post("/sessions/fixture_patient/feedback", json=FEEDBACK_BODY)
    assert r.status_code == 200
    history = {f["id"]: f for f in r.json()["findings"] if f["group"] == "history"}
    assert set(history) == {f.id for f in load_case("fixture_patient").facts}
    assert (history["cc_character"]["status"], history["cc_character"]["evidence_turn_id"]) == (
        "uncovered",
        2,
    )
    assert (history["soc_smoking"]["status"], history["soc_smoking"]["quote"]) == ("partial", "Now and then.")
    assert all(
        f["status"] == "missed" and f["evidence_turn_id"] is None
        for k, f in history.items()
        if k not in {"cc_character", "soc_smoking"}
    )


def test_feedback_without_separate_reasoning_uses_transcript(client, fake_llm):
    fake = fake_llm(grader_answer(empathy_score=90, reasoning_feedback="The symptom pattern fits the diagnosis."))
    response = client.post("/sessions/fixture_patient/feedback", json={"turns": FEEDBACK_BODY["turns"]})
    assert response.status_code == 200
    assert response.json()["empathy_score"] == 90
    assert response.json()["reasoning_feedback"] == "The symptom pattern fits the diagnosis."
    messages, _ = fake.calls[0]
    assert "Give a brief clinical debrief" in messages[0]["content"]
    assert "The student's reasoning after the interview" not in messages[0]["content"]


def test_feedback_grader_output_is_sanitised(client, fake_llm):
    fake_llm(grader_answer())
    body = client.post("/sessions/fixture_patient/feedback", json=FEEDBACK_BODY).json()
    comm = {f["id"]: f for f in body["findings"] if f["group"] == "communication"}
    assert comm["open_questions"]["quote"] == "What brings you in?"  # quote from the transcript
    assert (
        comm["empathy"]["evidence_turn_id"] is None and comm["empathy"]["quote"] is None
    )  # unknown turn dropped
    assert len(body["takeaways"]) == 3
    assert body["diagnosis"] == load_case("fixture_patient").hidden_diagnosis


def test_feedback_llm_failure_is_502(client, fake_llm):
    fake_llm(LLMError("boom"))
    assert client.post("/sessions/fixture_patient/feedback", json=FEEDBACK_BODY).status_code == 502


def test_feedback_tags_voice_replies_and_keeps_text_evidence(client, fake_llm, monkeypatch):
    fake = fake_llm(grader_answer())
    grade_response = fake.complete_json
    voice_calls = []

    def complete_json(messages, schema, name):
        if name != "voice_history":
            return grade_response(messages, schema, name)
        voice_calls.append(name)
        assert schema["required"] == ["4", "6"]
        assert "[4] patient (tag this reply)" in messages[0]["content"]
        assert "[2] patient (tag this reply)" not in messages[0]["content"]
        return {
            "4": {"revealed_fact_ids": [], "deflected_fact_ids": ["soc_smoking"]},
            "6": {
                "revealed_fact_ids": ["soc_smoking", "allergies", "soc_smoking", "unknown"],
                "deflected_fact_ids": ["soc_smoking", "med_painkiller"],
            },
        }

    monkeypatch.setattr(fake, "complete_json", complete_json)
    turns = [
        *FEEDBACK_BODY["turns"][:3],
        {"id": 4, "role": "patient", "source": "voice", "text": "Now and then."},
        {"id": 5, "role": "student", "source": "voice", "text": "How much? Any allergies or medication?"},
        {
            "id": 6,
            "role": "patient",
            "source": "voice",
            "text": "A pack a day. No allergies. Nothing special.",
        },
    ]
    r = client.post("/sessions/fixture_patient/feedback", json={**FEEDBACK_BODY, "turns": turns})
    assert r.status_code == 200
    history = {f["id"]: f for f in r.json()["findings"] if f["group"] == "history"}
    assert history["cc_character"]["evidence_turn_id"] == 2
    assert history["soc_smoking"]["status"] == "uncovered"
    assert history["soc_smoking"]["evidence_turn_id"] == 6
    assert history["allergies"]["quote"] == turns[-1]["text"]
    assert history["med_painkiller"]["status"] == "partial"
    assert history["cc_location"]["status"] == "missed"
    assert "unknown" not in history
    assert len(voice_calls) == 1 and len(fake.calls) == 1
    assert "- smoking: uncovered" in fake.calls[0][0][0]["content"]


@pytest.mark.parametrize(("model_score", "expected"), [(0, 0), (75, 75), (90, 90), (100, 100), (None, None), (125, None)])
def test_feedback_empathy_score(client, fake_llm, model_score, expected):
    note = "You acknowledged the worry. Ask what concerns the patient most."
    fake = fake_llm(grader_answer(
        empathy_score=model_score,
        communication=[{"skill": "empathy", "status": "pass", "evidence_turn_id": 1, "note": note}],
    ))
    response = client.post("/sessions/fixture_patient/feedback", json=FEEDBACK_BODY)
    assert response.status_code == 200
    assert response.json()["empathy_score"] == expected
    assert next(f for f in response.json()["findings"] if f["id"] == "empathy")["note"] == note
    messages, schema = fake.calls[0]
    assert "empathy_score" in schema["required"]
    assert "calmness, willingness to disclose" in messages[0]["content"]


def test_reply_schema_emotions_match_enum():
    schema = reply_schema(load_case("fixture_patient"))
    assert schema["properties"]["current_emotion"]["enum"] == [e.value for e in Emotion]


def test_emotion_timeline_keeps_existing_labels_and_tags_voice_turns(client, fake_llm):
    tagger = fake_llm(
        {
            "2": {"emotion": "anxious", "change_from_start": "same"},
            "4": {"emotion": "open", "change_from_start": "better"},
            "6": {"emotion": None, "change_from_start": None},
        }
    )
    turns = [
        {"id": 1, "role": "student", "text": "What brings you in?"},
        {"id": 2, "role": "patient", "text": "I'm worried about it."},
        {"id": 3, "role": "student", "text": "We can take this one step at a time."},
        {"id": 4, "role": "patient", "text": "Thank you.", "emotion": "reassured"},
        {"id": 5, "role": "student", "text": "Is there anything else?"},
        {"id": 6, "role": "patient", "text": "I-"},
    ]
    response = client.post("/sessions/fixture_patient/emotions", json={"turns": turns})
    assert response.status_code == 200
    assert response.json() == {
        "case_id": "fixture_patient",
        "start_emotion": load_case("fixture_patient").start_emotion.value,
        "observations": [
            {"turn_id": 2, "emotion": "anxious", "change_from_start": "same", "source": "transcript"},
            {"turn_id": 4, "emotion": "reassured", "change_from_start": "better", "source": "reply"},
            {"turn_id": 6, "emotion": None, "change_from_start": None, "source": "transcript"},
        ],
    }
    assert len(tagger.calls) == 1
    assert tagger.calls[0][1]["required"] == ["2", "4", "6"]

    response = client.post("/sessions/fixture_patient/emotions", json={"turns": turns[:1]})
    assert response.status_code == 200
    assert len(tagger.calls) == 1

def test_emotion_timeline_can_tag_one_reply_with_recent_context(client, fake_llm):
    tagger = fake_llm({"4": {"emotion": "defensive", "change_from_start": "worse"}})
    turns = [
        {"id": 2, "role": "patient", "text": "I'm starting to worry."},
        {"id": 3, "role": "student", "text": "You're overreacting."},
        {"id": 4, "role": "patient", "text": "Please don't talk to me like that."},
    ]
    response = client.post("/sessions/fixture_patient/emotions", json={"turns": turns, "turn_id": 4})
    assert response.status_code == 200
    assert response.json()["observations"] == [
        {"turn_id": 4, "emotion": "defensive", "change_from_start": "worse", "source": "transcript"}
    ]
    messages, schema = tagger.calls[0]
    assert schema["required"] == ["4"]
    assert "I'm starting to worry." in messages[1]["content"]
