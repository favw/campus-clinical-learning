"""Feedback after the interview: history checklist from code, communication + reasoning from an LLM grader."""

from pydantic import ValidationError

from backend.app.api.models import ApiModel, FeedbackReport, FeedbackRequest, FeedbackTurn, Finding, Takeaway
from backend.app.patient.engine import reply_schema
from backend.app.patient.llm import LLM, LLMError
from backend.app.patient.schema import CaseFile
from backend.app.prompts.render import render

TEMPLATE = "grader/system.md.j2"
EMPATHY_SCORES = (0, 25, 50, 75, 90, 100)
# Communication skills the grader judges: id -> label shown to the student
SKILLS = {
    "open_questions": "Open questions",
    "empathy": "Empathy",
    "jargon": "Plain language (no jargon)",
    "summary": "Summarising",
}


class HistoryTags(ApiModel):
    revealed_fact_ids: list[str]
    deflected_fact_ids: list[str]


def tag_voice_history(case: CaseFile, turns: list[FeedbackTurn], llm: LLM) -> list[FeedbackTurn]:
    voice_ids = {str(t.id) for t in turns if t.role == "patient" and t.source == "voice"}
    if not voice_ids:
        return turns

    fields = ("revealed_fact_ids", "deflected_fact_ids")
    reply_properties = reply_schema(case)["properties"]
    schema = {
        "type": "object",
        "properties": {turn_id: {"$ref": "#/$defs/HistoryTags"} for turn_id in sorted(voice_ids, key=int)},
        "required": sorted(voice_ids, key=int),
        "additionalProperties": False,
        "$defs": {
            "HistoryTags": {
                "type": "object",
                "properties": {name: reply_properties[name] for name in fields},
                "required": list(fields),
                "additionalProperties": False,
            },
        },
    }
    prompt = render("grader/voice_history.md.j2", facts=case.facts, turns=turns, voice_ids=voice_ids)
    data = llm.complete_json([{"role": "system", "content": prompt}], schema, "voice_history")
    try:
        tags = {turn_id: HistoryTags.model_validate(data[turn_id]) for turn_id in voice_ids}
    except (KeyError, TypeError, ValidationError) as exc:
        raise LLMError("The voice history tagger returned invalid fact tags.") from exc

    known = {fact.id for fact in case.facts}
    tagged = []
    for turn in turns:
        if turn.role != "patient" or turn.source != "voice":
            tagged.append(turn)
            continue
        annotation = tags[str(turn.id)]
        revealed = [fact_id for fact_id in dict.fromkeys(annotation.revealed_fact_ids) if fact_id in known]
        deflected = [
            fact_id for fact_id in dict.fromkeys(annotation.deflected_fact_ids)
            if fact_id in known and fact_id not in revealed
        ]
        tagged.append(turn.model_copy(update={"revealed_fact_ids": revealed, "deflected_fact_ids": deflected}))
    return tagged


def history_findings(case: CaseFile, turns: list[FeedbackTurn]) -> list[Finding]:
    # First patient turn that revealed the fact, else one that brushed it off, else missed. No LLM.
    patient_turns = [t for t in turns if t.role == "patient"]
    findings = []
    for f in case.facts:
        revealed = next((t for t in patient_turns if f.id in t.revealed_fact_ids), None)
        deflected = next((t for t in patient_turns if f.id in t.deflected_fact_ids), None)
        if revealed:
            status, turn, note = "uncovered", revealed, f.truth
        elif deflected:
            status, turn, note = "partial", deflected, f"Brushed off: ask again or more specifically. Behind it: {f.truth}"
        else:
            status, turn, note = "missed", None, f"Never came up. Behind it: {f.truth}"
        findings.append(
            Finding(
                id=f.id, label=f.topic, group="history", status=status,
                evidence_turn_id=turn.id if turn else None, quote=turn.text if turn else None, note=note,
            )
        )
    return findings


def grader_schema() -> dict:
    turn_ref = {"anyOf": [{"type": "integer"}, {"type": "null"}]}
    return {
        "type": "object",
        "additionalProperties": False,
        "required": ["communication", "takeaways", "reasoning_feedback", "empathy_score"],
        "properties": {
            "communication": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["skill", "status", "evidence_turn_id", "note"],
                    "properties": {
                        "skill": {"type": "string", "enum": list(SKILLS)},
                        "status": {"type": "string", "enum": ["pass", "flag"]},
                        "evidence_turn_id": turn_ref,
                        "note": {"type": "string"},
                    },
                },
            },
            "takeaways": {
                "type": "array",
                "items": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["text", "evidence_turn_id"],
                    "properties": {"text": {"type": "string"}, "evidence_turn_id": turn_ref},
                },
            },
            "reasoning_feedback": {"type": "string"},
            "empathy_score": {
                "anyOf": [{"type": "integer", "enum": list(EMPATHY_SCORES)}, {"type": "null"}],
            },
        },
    }


def grade(case: CaseFile, req: FeedbackRequest, llm: LLM) -> FeedbackReport:
    turns = tag_voice_history(case, req.turns, llm)
    history = history_findings(case, turns)
    prompt = render(
        TEMPLATE, case=case, turns=turns, history=history, reasoning=req.reasoning, skills=SKILLS,
    )
    data = llm.complete_json([{"role": "system", "content": prompt}], grader_schema(), "feedback")

    # Only real turn ids survive; quotes always come from the transcript, never from the model
    by_id = {t.id: t for t in req.turns}

    def ref(turn_id: int | None) -> int | None:
        return turn_id if turn_id in by_id else None

    seen: set[str] = set()
    communication = []
    for c in data.get("communication", []):
        if c["skill"] in seen:
            continue
        seen.add(c["skill"])
        tid = ref(c["evidence_turn_id"])
        communication.append(
            Finding(
                id=c["skill"], label=SKILLS[c["skill"]], group="communication", status=c["status"],
                evidence_turn_id=tid, quote=by_id[tid].text if tid else None, note=c["note"],
            )
        )
    takeaways = [Takeaway(text=t["text"], evidence_turn_id=ref(t["evidence_turn_id"])) for t in data.get("takeaways", [])][:3]
    empathy_score = data.get("empathy_score")
    return FeedbackReport(
        takeaways=takeaways,
        findings=history + communication,
        reasoning_feedback=data.get("reasoning_feedback", ""),
        empathy_score=empathy_score if type(empathy_score) is int and empathy_score in EMPATHY_SCORES else None,
        diagnosis=case.hidden_diagnosis,
    )
