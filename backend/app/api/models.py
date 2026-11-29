"""Request/response models of the HTTP API. Contract: docs/api_contract.md."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from backend.app.patient.schema import Disease, Emotion, PersonaAxes, SyntheaSex

__all__ = ["Emotion"]  # defined in schema.py, imported from here by API code and tests


Role = Literal["student", "patient"]
FindingStatus = Literal["uncovered", "partial", "missed", "pass", "flag"]
FindingGroup = Literal["history", "communication"]


class ApiModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ---------- GET /cases ----------


class VoiceConfig(ApiModel):
    voice: str
    instructions: str
    speed: float


class AvatarConfig(ApiModel):
    provider: str
    face_id: str


class PublicCase(ApiModel):
    """What the browser may see about a case: no facts, no truths, no diagnosis."""

    id: str
    title: str
    patient_name: str
    age: int
    sex: str
    occupation: str
    chief_complaint: str
    opening_line: str
    start_emotion: Emotion
    voice: VoiceConfig
    avatar: AvatarConfig | None = None


class SyntheaDraftRequest(ApiModel):
    """The filter form: Synthea finds the patient, the creator writes the person around the record."""

    disease: Disease
    age: int = Field(ge=0, le=120)
    sex: SyntheaSex
    persona_axes: PersonaAxes
    start_emotion: Emotion
    name: str = Field(default="", max_length=200)  # empty: the Synthea name
    occupation: str = Field(default="", max_length=200)  # empty: the creator writes one
    description: str = Field(default="", max_length=2000)  # optional notes for the creator


# ---------- POST /sessions/{case_id}/message ----------


class Turn(ApiModel):
    id: int = Field(ge=1)
    role: Role
    text: str
    emotion: Emotion | None = None  # patient turns: the mood from that reply (mood history)


class EmotionTimelineRequest(ApiModel):
    turns: list[Turn]
    turn_id: int | None = Field(default=None, ge=1)


class EmotionAnnotation(ApiModel):
    emotion: Emotion | None
    change_from_start: Literal["better", "same", "worse"] | None


class EmotionObservation(EmotionAnnotation):
    turn_id: int
    source: Literal["reply", "transcript"]


class EmotionTimeline(ApiModel):
    case_id: str
    start_emotion: Emotion  # the patient's mood at the start (case.start_emotion)
    observations: list[EmotionObservation]


class MessageRequest(ApiModel):
    turns: list[Turn] = []  # conversation so far, oldest first
    message: str = Field(min_length=1)


class TurnTags(ApiModel):
    """Per-turn tags from the text patient reply."""

    current_emotion: Emotion
    revealed_fact_ids: list[str] = []  # facts this reply disclosed (full lay_answer)
    deflected_fact_ids: list[str] = []  # facts asked about but brushed off (downplayed answer / deflection)


class PatientReply(TurnTags):
    reply: str  # inherits the tags, so the JSON stays flat as in the contract


# ---------- POST /sessions/{case_id}/voice ----------


class VoiceRequest(ApiModel):
    sdp: str  # the browser's WebRTC offer
    turns: list[Turn] = []  # earlier typed conversation, so voice continues from it


class VoiceAnswer(ApiModel):
    sdp: str  # OpenAI's WebRTC answer


# ---------- POST /sessions/{case_id}/feedback (stub until the end) ----------


class FeedbackTurn(Turn):
    source: Literal["voice"] | None = None
    revealed_fact_ids: list[str] = []  # copied from the PatientReply of that turn
    deflected_fact_ids: list[str] = []


class ReasoningInput(ApiModel):
    assessment: str
    next_question: str = ""


class FeedbackRequest(ApiModel):
    turns: list[FeedbackTurn]
    reasoning: ReasoningInput | None = None


class Finding(ApiModel):
    id: str  # fact id for group "history", e.g. "soc_smoking"
    label: str  # fact topic, e.g. "smoking"
    group: FindingGroup
    status: FindingStatus
    evidence_turn_id: int | None  # must be a turn id from the request, or null
    quote: str | None
    note: str


class Takeaway(ApiModel):
    text: str
    evidence_turn_id: int | None


class FeedbackReport(ApiModel):
    takeaways: list[Takeaway] = Field(max_length=3)
    findings: list[Finding]
    reasoning_feedback: str
    empathy_score: Literal[0, 25, 50, 75, 90, 100] | None = None
    diagnosis: str
