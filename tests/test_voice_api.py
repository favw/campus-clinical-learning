from types import SimpleNamespace
from unittest.mock import MagicMock

import httpx
import pytest
from fastapi.testclient import TestClient
from openai import APIStatusError, OpenAIError

from backend.app.main import app
from backend.app.patient.loader import load_case
from backend.app.patient.prompt import build_instructions
from backend.app.voice import realtime

client = TestClient(app)
OFFER = {"sdp": "offer-sdp"}


@pytest.fixture
def create_live(monkeypatch):
    openai = MagicMock()
    create = openai.return_value.__enter__.return_value.live.create
    create.return_value = SimpleNamespace(
        session=SimpleNamespace(id="sess_1"), transport=SimpleNamespace(sdp="answer-sdp")
    )
    monkeypatch.setenv("OPENAI_API_KEY", "server-key")
    monkeypatch.setattr(realtime, "OpenAI", openai)
    return create


def test_voice_starts_live_session_without_exposing_instructions(create_live):
    case_id = "fixture_patient"
    response = client.post(f"/sessions/{case_id}/voice", json=OFFER)

    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {"sdp": "answer-sdp"}
    params = create_live.call_args.kwargs
    assert params["transport"] == {"type": "webrtc", "sdp": "offer-sdp"}
    session = params["session"]
    assert session["model"] == "gpt-live-1"
    case = load_case(case_id)
    assert build_instructions(case, "voice") in session["instructions"]
    assert case.voice.base_instructions in session["instructions"]
    assert case.hidden_diagnosis not in session["instructions"]
    assert session["audio"] == {"output": {"voice": case.voice.openai_voice}}
    assert session["input"] == []


def test_voice_passes_typed_history(create_live):
    turns = [{"id": 1, "role": "student", "text": "Hi"}, {"id": 2, "role": "patient", "text": "Hello"}]
    client.post("/sessions/fixture_patient/voice", json={**OFFER, "turns": turns})
    assert create_live.call_args.kwargs["session"]["input"] == [
        {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "Hi"}]},
        {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "Hello"}]},
    ]


def test_voice_unknown_case_is_404_without_provider_call(create_live):
    assert client.post("/sessions/nope/voice", json=OFFER).status_code == 404
    create_live.assert_not_called()


def test_voice_missing_key_is_502(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    response = client.post("/sessions/fixture_patient/voice", json=OFFER)
    assert response.status_code == 502
    assert "OPENAI_API_KEY is not set" in response.json()["detail"]


def test_voice_provider_error_is_reported(create_live):
    create_live.side_effect = OpenAIError("provider details")
    response = client.post("/sessions/fixture_patient/voice", json=OFFER)
    assert response.status_code == 502
    assert response.json() == {"detail": "Could not start the OpenAI voice session: provider details"}


def test_voice_rejection_reports_upstream_status(create_live):
    upstream = httpx.Response(400, request=httpx.Request("POST", "https://api.openai.com/v1/live/sessions"))
    create_live.side_effect = APIStatusError(
        "Offer did not have an audio media section.", response=upstream, body=None
    )
    response = client.post("/sessions/fixture_patient/voice", json=OFFER)
    assert response.status_code == 502
    assert response.json() == {
        "detail": "OpenAI rejected the voice session (HTTP 400): Offer did not have an audio media section."
    }
