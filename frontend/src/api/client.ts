/**
 * API layer. Components only talk to the backend through these functions.
 * Endpoints and JSON shapes: docs/api_contract.md. Backend default: http://localhost:8000
 */
import type { CaseFile, EmotionTimeline, FeedbackReport, PatientCase, PatientReply, SyntheaDraftRequest, Turn } from '../types'

const API_URL = ((import.meta.env.VITE_API_URL as string | undefined) || 'http://localhost:8000').replace(/\/$/, '')

/** Error with the HTTP status, so callers can react to e.g. 501 */
export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function http<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, { headers: { 'Content-Type': 'application/json' }, ...init })
  if (!res.ok) {
    // The backend explains errors in { detail } (e.g. "OPENAI_API_KEY is not set")
    const body = await res.json().catch(() => ({}))
    const detail = typeof body.detail === 'string' ? body.detail : `${res.status} ${res.statusText}`
    throw new ApiError(res.status, detail)
  }
  return res.json() as Promise<T>
}

/** GET /cases */
export function listCases(): Promise<PatientCase[]> {
  return http('/cases')
}

/** POST /sessions/:caseId/message  { turns, message } → PatientReply */
export function sendToPatient(patient: PatientCase, turns: Turn[], message: string, signal?: AbortSignal): Promise<PatientReply> {
  const slim = turns.map(({ id, role, text, emotion }) => ({ id, role, text, emotion })) // emotion: mood history
  return http(`/sessions/${patient.id}/message`, { method: 'POST', body: JSON.stringify({ turns: slim, message }), signal })
}

/** POST /sessions/:caseId/voice  { sdp, turns } → { sdp }: the backend starts the Live session */
export async function startVoiceSession(patient: PatientCase, sdp: string, turns: Turn[], signal: AbortSignal): Promise<string> {
  const slim = turns.map(({ id, role, text }) => ({ id, role, text }))
  const answer = await http<{ sdp: string }>(`/sessions/${patient.id}/voice`, { method: 'POST', body: JSON.stringify({ sdp, turns: slim }), signal })
  return answer.sdp
}

export function recordEmotionTimeline(caseId: string, turns: Turn[], signal: AbortSignal, turnId?: number): Promise<EmotionTimeline> {
  const transcript = turns.map(({ id, role, text, emotion }) => ({ id, role, text, emotion }))
  return http(`/sessions/${caseId}/emotions`, { method: 'POST', body: JSON.stringify({ turns: transcript, turn_id: turnId }), signal })
}

/** POST /sessions/:caseId/feedback  { turns (with fact ids) } → FeedbackReport */
export function getFeedback(caseId: string, turns: Turn[], signal: AbortSignal): Promise<FeedbackReport> {
  const tagged = turns.map(({ id, role, text, source, revealed_fact_ids = [], deflected_fact_ids = [] }) => ({
    id, role, text, source, revealed_fact_ids, deflected_fact_ids,
  }))
  return http(`/sessions/${caseId}/feedback`, { method: 'POST', body: JSON.stringify({ turns: tagged }), signal })
}

/** POST /cases/draft/synthea → full case with its synthetic medical record */
export function draftSyntheaCase(profile: SyntheaDraftRequest): Promise<CaseFile> {
  return http('/cases/draft/synthea', { method: 'POST', body: JSON.stringify(profile) })
}

/** POST /cases  { case } → the saved patient (public view) */
export function saveCase(c: CaseFile): Promise<PatientCase> {
  return http('/cases', { method: 'POST', body: JSON.stringify({ case: c }) })
}
