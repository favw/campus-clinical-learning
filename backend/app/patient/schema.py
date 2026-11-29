"""Pydantic models for case files in cases/*.json (the JSON files are the source of truth)."""

from collections import Counter
from enum import StrEnum
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

Disease = Literal["appendicitis", "type_2_diabetes", "osteoarthritis", "hypertension"]  # selectable hidden diagnoses
SyntheaSex = Literal["female", "male"]
Reveal = Literal["volunteer", "on_ask", "on_specific_ask", "on_trust"]
# Persona axes based on PatientSim (Kyung et al., NeurIPS 2025); behaviour texts are our own, in the template
PersonalityType = Literal["impatient", "overanxious", "distrustful", "overly_positive", "verbose", "neutral"]
Recall = Literal["high", "low"]
# Voices offered for the patient (the Live voice session uses case.voice.openai_voice)
LiveVoice = Literal["alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse"]


class Emotion(StrEnum):
    """The only emotion labels; frontend and backend use exactly these. Descriptions live in the template."""

    DISMISSIVE = "dismissive"
    GUARDED = "guarded"
    DEFENSIVE = "defensive"
    OPEN = "open"
    ANXIOUS = "anxious"
    REASSURED = "reassured"


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Patient(Strict):
    name: str
    age: int = Field(ge=0, le=120)
    sex: str
    occupation: str
    family: str
    life_story: str


class PersonaAxes(Strict):
    personality_primary: PersonalityType
    personality_secondary: PersonalityType | None = None
    recall: Recall

    @model_validator(mode="after")
    def _secondary_differs(self) -> "PersonaAxes":
        if self.personality_secondary == self.personality_primary:
            raise ValueError("personality_secondary must differ from personality_primary")
        return self


class Personality(Strict):
    speech_style: str
    humor: str


class Situation(Strict):
    setting: str
    arrival: str
    companion: str
    time_pressure: str
    wants_from_visit: str


class BiographyAnchor(Strict):
    memory: str
    why_it_matters: str


class AttitudeToIllness(Strict):
    past_experiences: str
    fears: str
    health_knowledge: str


class ConversationBehavior(Strict):
    open_questions: str  # how they answer open questions
    closed_questions: str  # how they answer yes/no questions
    quirks: list[str]


class Ice(Strict):
    ideas: str
    concerns: str
    expectations: str


class Trigger(Strict):
    when: str
    effect: str


class Emotions(Strict):
    triggers: list[Trigger]


class ChiefComplaint(Strict):
    lay_phrasing: str
    opening_line: str


class Fact(Strict):
    id: str
    topic: str
    truth: str
    lay_answer: str
    downplayed_answer: str | None = None
    delivery: str | None = None
    reveal: Reveal


class Voice(Strict):
    openai_voice: str
    base_instructions: str
    speed: float = Field(ge=0.25, le=4.0)


class Avatar(Strict):
    provider: str  # e.g. "simli"; provider not decided yet
    face_id: str


class SyntheaHistoryEntry(Strict):
    description: str
    start: str
    stop: str  # empty = still active on the interview date
    reason: str | None = None  # medications: REASONDESCRIPTION


class SyntheaRecord(Strict):
    """The record as it stood the day before the diagnosis (the interview date)."""

    name: str
    age: int = Field(ge=0, le=120)  # age at diagnosis
    sex: SyntheaSex
    interview_date: str
    matched_diagnosis: str
    conditions: list[SyntheaHistoryEntry]
    prescriptions: list[SyntheaHistoryEntry]
    allergies: list[SyntheaHistoryEntry]
    procedures: list[SyntheaHistoryEntry]
    smoking_status: str | None = None


class SyntheaSource(Strict):
    disease: Disease
    record_facts: SyntheaRecord


class CaseFile(Strict):
    schema_version: str
    id: str
    title: str
    hidden_diagnosis: str
    patient: Patient
    persona_axes: PersonaAxes
    start_emotion: Emotion
    situation: Situation
    biography_anchors: list[BiographyAnchor] = Field(min_length=2, max_length=5)
    attitude_to_illness: AttitudeToIllness
    conversation_behavior: ConversationBehavior
    personality: Personality
    ice: Ice
    emotions: Emotions
    chief_complaint: ChiefComplaint
    facts: list[Fact] = Field(min_length=1)
    rules: list[str]
    voice: Voice
    avatar: Avatar | None = None
    synthea: SyntheaSource | None = Field(default=None, exclude_if=lambda value: value is None)

    @model_validator(mode="after")
    def _unique_fact_ids(self) -> "CaseFile":
        dupes = sorted(fid for fid, n in Counter(f.id for f in self.facts).items() if n > 1)
        if dupes:
            raise ValueError(f"duplicate fact ids: {', '.join(dupes)}")
        return self
