# ClinicaTrace

ClinicaTrace is a virtual patient simulator for medical students to practice taking a patient history. Interview a simulated patient by text or voice, submit your clinical assessment, and review feedback alongside the interview transcript. The app pairs a React and TypeScript frontend with a FastAPI backend.

## Run locally

You’ll need Python 3.12 or newer, `uv`, and Node.js 22.12 or newer. Set `OPENAI_API_KEY` in the repository-root `.env` for live patient replies, voice, and feedback.

From the repository root, start the API on port 8000.

```sh
cp .env.example .env
# Set OPENAI_API_KEY in .env before starting the API.
uv sync --locked
uv run uvicorn backend.app.main:app --reload
```

In a second terminal, from the repository root, start the frontend.

```sh
cd frontend
npm ci
npm run dev
```

Open [the simulator](http://localhost:5173/patient). To use voice, select **Start voice** and grant microphone access.

## Project files

- [`cases/`](cases/) contains the patient scenarios.
- [`docs/patient_engine.md`](docs/patient_engine.md) describes case data, prompts, and the patient engine.
- [`docs/api_contract.md`](docs/api_contract.md) describes the API.
- [`frontend/README.md`](frontend/README.md) covers frontend setup and voice checks.
