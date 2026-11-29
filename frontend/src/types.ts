// Shared data shapes. They mirror the backend API exactly (snake_case).
// Contract: docs/api_contract.md · backend models: backend/app/api/models.py

/** Patient mood. Mirrors the backend `Emotion` enum: use only these six labels. */
export type Emotion = 'dismissive' | 'guarded' | 'defensive' | 'open' | 'anxious' | 'reassured'

/** GET /cases: the public view of a case (no facts, no diagnosis) */
export interface PatientCase {
  id: string
  title: string
  patient_name: string
  age: number
  sex: string
  occupation: string
  chief_complaint: string
  opening_line: string
  start_emotion: Emotion
  /** OpenAI voice settings for this patient */
  voice: { voice: string; instructions: string; speed: number }
  /** Talking avatar, if the case defines one (provider not decided yet) */
  avatar: { provider: string; face_id: string } | null
}

export interface EmotionTimeline {
  case_id: string
  start_emotion: Emotion
  observations: {
    turn_id: number
    emotion: Emotion | null
    change_from_start: 'better' | 'same' | 'worse' | null
    source: 'reply' | 'transcript'
  }[]
}

/** One message in the conversation. `id` is the turn number (1, 2, 3 …). */
export interface Turn {
  id: number
  role: 'student' | 'patient'
  source?: 'voice'
  text: string
  emotion?: Emotion
  latency_ms?: number
  revealed_fact_ids?: string[]
  deflected_fact_ids?: string[]
}

/** POST /sessions/:caseId/message response */
export interface PatientReply {
  reply: string
  current_emotion: Emotion
  revealed_fact_ids: string[]
  deflected_fact_ids: string[]
}

export type FindingStatus = 'uncovered' | 'partial' | 'missed' | 'pass' | 'flag'

export interface Finding {
  id: string
  label: string
  group: 'history' | 'communication'
  status: FindingStatus
  /** Turn that proves this judgment; null if nothing in the transcript (e.g. never asked) */
  evidence_turn_id: number | null
  quote: string | null
  note: string
}

export interface Takeaway {
  text: string
  evidence_turn_id: number | null
}

/** POST /sessions/:caseId/feedback response */
export interface FeedbackReport {
  takeaways: Takeaway[]
  findings: Finding[]
  reasoning_feedback: string
  empathy_score: number | null
  diagnosis: string
}

/** Case creator: the full case file (cases/*.json) as the backend drafts and saves it. Teacher-only. */
export type Reveal = 'volunteer' | 'on_ask' | 'on_specific_ask' | 'on_trust'
export interface CaseFact {
  id: string
  topic: string
  truth: string
  lay_answer: string
  downplayed_answer: string | null
  delivery: string | null
  reveal: Reveal
}
export type SyntheaSex = 'female' | 'male'
export type Disease = 'appendicitis' | 'type_2_diabetes' | 'osteoarthritis' | 'hypertension' // the selectable hidden diagnoses
export type PersonalityType = 'impatient' | 'overanxious' | 'distrustful' | 'overly_positive' | 'verbose' | 'neutral'
export type Recall = 'high' | 'low'
export interface PersonaAxes { personality_primary: PersonalityType; personality_secondary: PersonalityType | null; recall: Recall }

/** POST /cases/draft/synthea: the filter form */
export interface SyntheaDraftRequest {
  disease: Disease
  age: number
  sex: SyntheaSex
  persona_axes: PersonaAxes
  start_emotion: Emotion
  name?: string // empty: the Synthea name
  occupation?: string // empty: written by the creator
  description?: string
}

interface SyntheaHistoryEntry {
  description: string
  start: string
  stop: string // empty = still active on the interview date
  reason?: string | null
}

interface SyntheaSource {
  disease: Disease
  record_facts: {
    name: string
    age: number
    sex: SyntheaSex
    interview_date: string
    matched_diagnosis: string
    conditions: SyntheaHistoryEntry[]
    prescriptions: SyntheaHistoryEntry[]
    allergies: SyntheaHistoryEntry[]
    procedures: SyntheaHistoryEntry[]
    smoking_status: string | null
  }
}

export interface Situation { setting: string; arrival: string; companion: string; time_pressure: string; wants_from_visit: string }
export interface BiographyAnchor { memory: string; why_it_matters: string }
export interface AttitudeToIllness { past_experiences: string; fears: string; health_knowledge: string }
export interface ConversationBehavior { open_questions: string; closed_questions: string; quirks: string[] }

export interface CaseFile {
  title: string
  hidden_diagnosis: string
  patient: { name: string; age: number; sex: string; occupation: string; family: string; life_story: string }
  persona_axes: PersonaAxes
  start_emotion: Emotion
  situation: Situation
  biography_anchors: BiographyAnchor[] // 2 to 5
  attitude_to_illness: AttitudeToIllness
  conversation_behavior: ConversationBehavior
  personality: { speech_style: string; humor: string }
  emotions: { triggers: { when: string; effect: string }[] }
  ice: { ideas: string; concerns: string; expectations: string }
  chief_complaint: { lay_phrasing: string; opening_line: string }
  facts: CaseFact[]
  voice: { openai_voice: string; base_instructions: string; speed: number }
  avatar: { provider: string; face_id: string } | null
  synthea?: SyntheaSource
  [k: string]: unknown // rules, ids: kept as drafted
}
