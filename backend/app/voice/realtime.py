"""Start an OpenAI Live (gpt-live-1) voice session: the browser's WebRTC offer goes through the backend."""

import os

from openai import APIConnectionError, APIStatusError, OpenAI, OpenAIError

from backend.app.api.models import Turn
from backend.app.patient.llm import LLMError
from backend.app.patient.prompt import build_instructions, build_voice_config
from backend.app.patient.schema import CaseFile

LIVE_MODEL = "gpt-live-1"


def history(turns: list[Turn]) -> list[dict]:
    # Earlier (typed) conversation, so voice continues where text left off
    return [
        {"type": "message", "role": "user", "content": [{"type": "input_text", "text": t.text}]}
        if t.role == "student"
        else {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": t.text}]}
        for t in turns
        if t.text
    ]


def create_live_session(case: CaseFile, offer_sdp: str, turns: list[Turn]) -> str:
    """Returns OpenAI's SDP answer for the browser."""
    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        raise LLMError("OPENAI_API_KEY is not set (see .env.example)")

    voice = build_voice_config(case)
    try:
        with OpenAI(
            api_key=api_key, base_url="https://api.openai.com/v1", timeout=15, max_retries=0
        ) as client:
            live = client.live.create(
                session={
                    "model": LIVE_MODEL,
                    "instructions": f"{build_instructions(case, 'voice')}\n\nVoice delivery: {voice['instructions']}",
                    "audio": {"output": {"voice": voice["voice"]}},
                    "input": history(turns),
                },
                transport={"type": "webrtc", "sdp": offer_sdp},
            )
    except APIStatusError as exc:
        raise LLMError(f"OpenAI rejected the voice session (HTTP {exc.status_code}): {exc.message}") from exc
    except APIConnectionError as exc:
        raise LLMError("The backend could not reach OpenAI to start the voice session") from exc
    except OpenAIError as exc:
        raise LLMError(f"Could not start the OpenAI voice session: {exc}") from exc

    return live.transport.sdp
