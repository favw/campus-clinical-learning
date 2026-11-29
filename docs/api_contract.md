# API contract (backend ↔ frontend)

Base URL: `http://localhost:8000` (frontend: `VITE_API_URL`). JSON, snake_case. Models: `backend/app/api/models.py`.
The backend is stateless. The frontend sends its conversation history with text requests and keeps its own copy of the Realtime transcript.

## Shared values

- **Case id**: file name in `cases/`, e.g. `angina_downplayer`, `angina_anxious`.
- **Fact id**: `facts[].id` from the case file, e.g. `soc_smoking`, `med_ramipril`. The label shown in the UI is the fact `topic`.
- **Emotion**: `dismissive | guarded | defensive | open | anxious | reassured`, defined once as `Emotion` in `backend/app/api/models.py`. Meanings are in `docs/patient_engine.md`.
- **Turn id**: numbered by the frontend, 1, 2, 3 … The student message becomes `turns.length + 1` and the reply `+ 2`.

## `GET /cases`

The public view of every case. The case summaries omit facts, truths and `hidden_diagnosis`.

```json
[{
  "id": "angina_downplayer",
  "title": "Exertional chest tightness - the downplayer",
  "patient_name": "Ravi Sharma", "age": 58, "sex": "male",
  "occupation": "Delivery truck driver at a regional parcel depot, 31 years",
  "chief_complaint": "Tightness in the chest when climbing stairs",
  "opening_line": "Honestly, it's probably nothing. My wife made me come.",
  "start_emotion": "dismissive",
  "voice": { "voice": "ash", "instructions": "Middle-aged working man…", "speed": 0.95 },
  "avatar": null
}]
```

`avatar` is `{ "provider": "simli", "face_id": "…" }` once a case defines one. Otherwise it is `null`.

## `POST /sessions/{case_id}/message`

```json
// request
{ "turns": [{ "id": 1, "role": "student", "text": "What brings you in?" },
            { "id": 2, "role": "patient", "text": "Honestly, it's probably nothing…" }],
  "message": "Do you smoke?" }
// response
{ "reply": "Now and then.",
  "current_emotion": "guarded",
  "revealed_fact_ids": [],
  "deflected_fact_ids": ["soc_smoking"] }
```

- **revealed**: the reply gave the fact's real answer (`lay_answer`).
- **deflected**: the student asked about the fact, but the patient gave the downplayed answer or brushed it off.
- The server drops unknown fact ids. The frontend stores both lists on the patient turn, because `/feedback` needs them.
- Patient turns in `turns` may carry `"emotion"` (the `current_emotion` of that reply). The server tells the model its last mood, so moods change gradually. Optional: without it the model guesses from the text.

## `POST /sessions/{case_id}/voice`

Starts an [OpenAI Live](https://developers.openai.com/api/docs/guides/voice-webrtc?api=live) session with `gpt-live-1`.
The browser creates its WebRTC offer (mic track + `oai-events` data channel) and sends it here. The backend calls
`POST /v1/live/sessions` with the case's voice prompt, voice and the earlier typed turns, and returns OpenAI's answer.
The API key never leaves the backend. The response has `Cache-Control: no-store`.

```json
// request
{ "sdp": "v=0…", "turns": [{ "id": 1, "role": "student", "text": "Hi" }] }
// response
{ "sdp": "v=0…" }
```

Patient audio comes back on the WebRTC media track. The data channel carries `session.started`,
`session.input_transcript.delta` / `session.output_transcript.delta` (turns are built from these) and
`session.usage.updated` (billing). Typed text is paused during voice. Voice turns have no emotion or fact tags.

The response contains only the SDP answer, never the prompt or the API key. Live's `session.started` event on the browser's data channel can include the resolved session (with the instructions, i.e. the case facts); the rendered prompt never contains `hidden_diagnosis`.

## `POST /sessions/{case_id}/feedback`

```json
// request: turns as above, patient turns carry the fact ids from their reply
{ "turns": [{ "id": 4, "role": "patient", "text": "Now and then.", "revealed_fact_ids": [], "deflected_fact_ids": ["soc_smoking"] }] }
// response
{ "takeaways": [{ "text": "…", "evidence_turn_id": 4 }],
  "findings": [{ "id": "soc_smoking", "label": "smoking", "group": "history", "status": "partial",
                 "evidence_turn_id": 4, "quote": "Now and then.", "note": "…" }],
  "reasoning_feedback": "…",
  "diagnosis": "Stable angina pectoris…" }
```

- Review requests feedback automatically when the interview ends. Clients may optionally supply `reasoning` with an `assessment` and `next_question`. When omitted, `reasoning_feedback` is a clinical debrief based on the transcript.
- Up to 3 takeaways.
- `group` is `history` or `communication`.
- `status` is `uncovered | partial | missed | pass | flag`.
- `evidence_turn_id` is always a turn id from the request, or `null`.
- History findings (one per case fact) come from code: `uncovered` if a patient turn revealed the fact,
  else `partial` if one brushed it off, else `missed`. Communication findings (open questions, empathy,
  jargon, summary), takeaways and `reasoning_feedback` come from one LLM call (`prompts/grader/system.md.j2`).
- Quotes are always the text of the evidence turn, never written by the model.

## `POST /cases/draft/synthea` (patient from a Synthea record)

```json
// request
{ "disease": "type_2_diabetes", "age": 50, "sex": "female",
  "persona_axes": { "personality_primary": "distrustful", "personality_secondary": "impatient", "recall": "low" },
  "start_emotion": "defensive",
  "name": "", "occupation": "", "description": "" }
// response: a full draft case in the cases/*.json format, "id": "draft", "avatar": null,
// plus "synthea": { "disease": "...", "record_facts": { ... } }
```

- `disease`: `appendicitis | type_2_diabetes | osteoarthritis | hypertension` (the selectable hidden diagnoses).
- `persona_axes.personality_primary` / `personality_secondary`: `impatient | overanxious | distrustful | overly_positive | verbose | neutral` (secondary optional, must differ); `recall`: `high | low`. `start_emotion`: one of the emotion labels.
- `name` / `occupation` empty: the Synthea name / an occupation written by the creator. `description`: optional notes for the creator.
- One Synthea run generates a pool of 30 patients; the one whose diagnosis age is closest to `age` (±2 years) is used, the rest are discarded. The interview date is the diagnosis date; only history from before that day is used. See `docs/patient_engine.md`.
- `record_facts`: `name`, `age` (at diagnosis), `sex`, `interview_date`, `matched_diagnosis`, `conditions`, `prescriptions` (with `reason`), `allergies`, `procedures` (each `{description, start, stop, reason}`, `stop` empty = still active), `smoking_status`.
- Seven LLM calls (`GENERATE_MODEL`, see `docs/patient_engine.md`). Invalid output, medical content in the person part (after one retry) or a bad fact id is a 502; nothing is saved.
- Errors: 422 when neither the first simulation nor the automatic age fallback yields a matching diagnosis, 504 when Synthea times out, 503 when Java or the JAR is missing.

## `POST /cases` (save a case)

```json
// request
{ "case": { ...full case, as returned by /cases/draft/synthea and optionally edited by the teacher... } }
// response (201): the public view, same shape as one item of GET /cases
```

- Writes `cases/<id>.json`. The id is made from the patient's name (`linda_hoffmann`, then `linda_hoffmann_2`, …); existing files are never overwritten.

## Errors

| Status | When | Body |
|---|---|---|
| 404 | unknown case id | `{ "detail": "…" }` |
| 422 | invalid request body | FastAPI validation detail |
| 502 | the LLM call failed or returned invalid output | `{ "detail": "…" }` |

CORS allows `http://localhost:5173`.

## `POST /sessions/{case_id}/emotions`

Send `{"turns": [...]}` using the same transcript shape as `POST /sessions/{case_id}/message`. The endpoint returns the patient's starting mood (`start_emotion`, one of the emotion labels), plus an ordered `observations` list with one entry per patient turn.

```json
{
  "case_id": "angina_anxious",
  "start_emotion": "anxious",
  "observations": [
    { "turn_id": 2, "emotion": "anxious", "source": "transcript" },
    { "turn_id": 4, "emotion": "reassured", "source": "reply" }
  ]
}
```

For live avatar updates, include an optional `turn_id` to classify only that patient reply while using the supplied preceding turns as context.

The endpoint preserves existing reply labels and infers missing labels from the transcript. An ambiguous or incomplete reply can have `emotion: null`. Review saves the raw observations in browser storage under `clinicatrace.emotions.<id>` and offers a JSON download. The saved record contains no dialogue text or audio.
