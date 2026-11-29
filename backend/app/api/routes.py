"""HTTP endpoints. Contract: docs/api_contract.md."""

from subprocess import CalledProcessError, TimeoutExpired
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel

from backend.app.api.models import (
    AvatarConfig,
    EmotionTimeline,
    EmotionTimelineRequest,
    FeedbackReport,
    FeedbackRequest,
    MessageRequest,
    PatientReply,
    PublicCase,
    SyntheaDraftRequest,
    VoiceAnswer,
    VoiceConfig,
    VoiceRequest,
)
from backend.app.patient.creator import draft_case, save_case
from backend.app.patient.emotion import record_timeline
from backend.app.patient.engine import patient_turn
from backend.app.patient.feedback import grade
from backend.app.patient.llm import LLM, get_generate_llm, get_llm
from backend.app.patient.loader import list_cases, load_case
from backend.app.patient.prompt import build_voice_config
from backend.app.patient.schema import CaseFile
from backend.app.voice.realtime import create_live_session
from gen_pat.case_stub import build_fixed

router = APIRouter()


def to_public(case: CaseFile) -> PublicCase:
    # Keep case facts, truths and the diagnosis out of the public summary.
    p = case.patient
    return PublicCase(
        id=case.id,
        title=case.title,
        patient_name=p.name,
        age=p.age,
        sex=p.sex,
        occupation=p.occupation,
        chief_complaint=case.chief_complaint.lay_phrasing,
        opening_line=case.chief_complaint.opening_line,
        start_emotion=case.start_emotion,
        voice=VoiceConfig(**build_voice_config(case)),
        avatar=AvatarConfig(**case.avatar.model_dump()) if case.avatar else None,
    )


def case_or_404(case_id: str) -> CaseFile:
    if case_id not in list_cases():
        raise HTTPException(404, f"unknown case id '{case_id}'")
    return load_case(case_id)


@router.get("/cases")
def get_cases() -> list[PublicCase]:
    return [to_public(load_case(case_id)) for case_id in list_cases()]


class SaveRequest(BaseModel):
    case: CaseFile


@router.post("/cases/draft/synthea")
def post_synthea_draft(req: SyntheaDraftRequest, llm: Annotated[LLM, Depends(get_generate_llm)]) -> CaseFile:
    # Case creator: Synthea record + filter form -> full draft case (incl. facts and diagnosis) for review
    try:
        fixed, facts, source = build_fixed(req)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    except TimeoutExpired as exc:
        raise HTTPException(504, "Synthea took too long. Try a different patient profile.") from exc
    except (OSError, CalledProcessError) as exc:
        raise HTTPException(
            503, "Synthea is unavailable. Check the Java and JAR setup in gen_pat/README.md."
        ) from exc
    return draft_case(req.description, llm, fixed, facts, source)


@router.post("/cases", status_code=201)
def post_case(req: SaveRequest) -> PublicCase:
    return to_public(load_case(save_case(req.case)))


@router.post("/sessions/{case_id}/message")
def post_message(
    case: Annotated[CaseFile, Depends(case_or_404)],  # resolved before the LLM, so unknown ids are 404
    req: MessageRequest,
    llm: Annotated[LLM, Depends(get_llm)],
) -> PatientReply:
    return patient_turn(case, req.turns, req.message, llm)


@router.post("/sessions/{case_id}/voice")
def post_voice(
    case: Annotated[CaseFile, Depends(case_or_404)], req: VoiceRequest, response: Response
) -> VoiceAnswer:
    response.headers["Cache-Control"] = "no-store"
    return VoiceAnswer(sdp=create_live_session(case, req.sdp, req.turns))


@router.post("/sessions/{case_id}/emotions")
def post_emotions(
    case: Annotated[CaseFile, Depends(case_or_404)],
    req: EmotionTimelineRequest,
    llm: Annotated[LLM, Depends(get_llm)],
) -> EmotionTimeline:
    return record_timeline(case, req.turns, llm, turn_id=req.turn_id)


@router.post("/sessions/{case_id}/feedback")
def post_feedback(
    case: Annotated[CaseFile, Depends(case_or_404)],
    req: FeedbackRequest,
    llm: Annotated[LLM, Depends(get_llm)],
) -> FeedbackReport:
    # History checklist from the fact ids (code), communication + reasoning from the grader (LLM)
    return grade(case, req, llm)
