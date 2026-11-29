# ClinicaTrace: frontend

Virtual patient practice for medical students. One page, two views:

1. **Consultation**: talk to the patient and follow the transcript alongside the patient card. The voice reflects the patient's personality and mood.
2. **Review**: the student submits their reasoning *first* (Reply: Assessment), then sees the top takeaways and a findings checklist where every item links to the exact turn that proves it ("receipts").

Two patients with the same disease (stable angina): Ravi (downplaying) and Linda (anxious). Patients come from the backend (`GET /cases`, source: `cases/*.json` in the repo root). The frontend holds no case data.

Scope is deliberately limited to what the two challenges ask for. No login, landing page, teacher tools or dark mode.

## Run it

```bash
cd frontend
npm install
npm run dev        # http://localhost:5173/patient
```

Set `OPENAI_API_KEY` in the repository-root `.env` used by FastAPI. Open `/patient` on localhost or HTTPS in a WebRTC-capable browser. Select **Start voice**, grant microphone access, and speak. The patient replies using `gpt-realtime-2.1` and you can interrupt by speaking. **End voice** releases the microphone. The mute control silences playback while keeping the transcript.

You can type into the same conversation while voice is connected. With voice off, typed questions use the text endpoint. Starting voice again resumes from the visible transcript.

## Backend

The frontend needs the backend running (patients, replies and grading all come from it):

```bash
uv run uvicorn backend.app.main:app --reload   # from the repo root, http://localhost:8000
```

`VITE_API_URL` defaults to `http://localhost:8000`. All calls live in [`src/api/client.ts`](src/api/client.ts), shapes in [`src/types.ts`](src/types.ts).
The API contract (endpoints, ids, emotion labels) is [`docs/api_contract.md`](../docs/api_contract.md) in the repo root.

## Debug mode

Press **Shift + D** (or open `/?debug`) to show the round-trip time on every reply and the average on the patient card.

## Voice checks

Run `node --experimental-strip-types --test tests/realtime.test.mjs` from `frontend/` to test the WebRTC client with mocked browser and OpenAI events.
