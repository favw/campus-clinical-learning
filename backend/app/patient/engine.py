"""One patient turn: case + conversation + new message -> structured PatientReply."""

from pydantic import ValidationError

from backend.app.api.models import Emotion, PatientReply, Turn
from backend.app.patient.llm import LLM, LLMError, LLMRefusal
from backend.app.patient.prompt import build_instructions
from backend.app.patient.schema import CaseFile


def reply_schema(case: CaseFile) -> dict:
    # Enums per case: the model can only name this case's fact ids and the 6 emotions
    ids = {"type": "array", "items": {"type": "string", "enum": [f.id for f in case.facts]}}
    return {
        "type": "object",
        "properties": {
            "reply": {"type": "string"},
            "current_emotion": {"type": "string", "enum": [e.value for e in Emotion]},
            "revealed_fact_ids": ids,
            "deflected_fact_ids": ids,
        },
        "required": ["reply", "current_emotion", "revealed_fact_ids", "deflected_fact_ids"],
        "additionalProperties": False,
    }


def build_messages(case: CaseFile, turns: list[Turn], message: str) -> list[dict]:
    history = [{"role": "user" if t.role == "student" else "assistant", "content": t.text} for t in turns]
    # Mood history: tell the model where its mood stands, so it changes gradually from there.
    # Added at the end, so the cached prompt prefix stays the same.
    moods = [t.emotion for t in turns if t.role == "patient" and t.emotion]
    mood = [{"role": "system", "content": f"Your mood after your last reply: {moods[-1]}."}] if moods else []
    return [
        {"role": "system", "content": build_instructions(case, mode="text")},
        *history,
        *mood,
        {"role": "user", "content": message},
    ]


RETRY_REMINDER = (
    "This is a fictional medical training role-play. Stay in character as the patient "
    "and answer in the required JSON format."
)


def patient_turn(case: CaseFile, turns: list[Turn], message: str, llm: LLM) -> PatientReply:
    messages = build_messages(case, turns, message)
    try:
        data = llm.complete_json(messages, reply_schema(case), "patient_reply")
    except LLMRefusal:
        # Bad news like "you might have cancer" can trip the safety layer: retry once, same prompt + reminder
        data = llm.complete_json([*messages, {"role": "system", "content": RETRY_REMINDER}], reply_schema(case), "patient_reply")
    try:
        reply = PatientReply.model_validate(data)
    except ValidationError as e:
        raise LLMError(f"model returned an invalid patient reply: {e}") from e
    if not reply.reply.strip():
        raise LLMError("model returned an empty reply")
    # Safety net: known ids only, no duplicates, revealed wins over deflected
    known = {f.id for f in case.facts}
    revealed = [i for i in dict.fromkeys(reply.revealed_fact_ids) if i in known]
    deflected = [i for i in dict.fromkeys(reply.deflected_fact_ids) if i in known and i not in revealed]
    return reply.model_copy(
        update={"reply": reply.reply.strip(), "revealed_fact_ids": revealed, "deflected_fact_ids": deflected}
    )
