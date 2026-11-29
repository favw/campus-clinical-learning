<div align="center">

# ClinicaTrace

**Practice taking a patient history in a simulated consultation.**

Interview by text or voice, then see which questions helped you uncover the patient's story.

[How it works](#how-it-works) · [Clinical safeguards](#how-we-ground-the-cases) · [Run locally](#run-locally)

</div>

![The ClinicaTrace consultation screen with a simulated patient, voice controls, and a transcript panel](docs/screenshots/consultation.webp)

## How it works

1. **Interview a patient.** Ask about what brought them in, follow up on their answers, and explore their history. Type your questions or switch to voice and continue in the same conversation.
2. **Wrap up the interview.** Summarize what you heard and explain what you think is going on before selecting **End Interview & Grade**.
3. **Review the conversation.** See what you uncovered, what you missed, and where your communication helped. Findings with evidence link to the actual line in the transcript so you can revisit the exchange.

## How we ground the cases

| Safeguard | What it means in practice |
| --- | --- |
| **Start from a simulated health record** | Synthea, an open-source patient simulator, generates a pool of fictional records. ClinicaTrace chooses a patient whose first matching diagnosis is closest to the requested age and shows the selected age in the draft if it differs. |
| **Set the interview on the day of diagnosis** | We take the history from before that day. For example, a patient coming in for their first diabetes diagnosis won't already mention the diabetes medicine started at that visit. |
| **Build the medical history directly from the record** | Code turns prior conditions, ongoing medicines, allergies, operations, and smoking history into patient answers. It combines duplicate entries and leaves out details the record doesn't supply, such as how often a medicine is taken. |
| **Give the AI specific jobs** | The AI writes a biography, a way of speaking, and a plausible reason for the visit in separate steps. The supplied history stays fixed. The app checks the draft's structure, checks selected biography fields for medical terms, and lets the teacher review and edit the draft before saving. |
| **Keep the answer key for review** | The patient plays the scene using the case facts and instructions for when to share them. Learners see the diagnosis in the review, where evidence quotes are pulled directly from the transcript. |

The checks ground each case in a consistent fictional record. The teacher review is where AI-written symptoms, personal details, and phrasing can be checked for clinical plausibility before the case is used for practice.

## Different patients, even with the same condition

Try the two included angina cases. One patient downplays their chest tightness. The other is demanding. Even when the underlying condition is the same, what you hear depends on how the patient remembers events, what worries them, and how you ask.

Use **New patient** to draft another case. Choose the condition, target age, sex, personality, recall, and starting mood. The draft gives the patient a life story, memories, and a way of speaking alongside their simulated health history. The creator supports appendicitis, type 2 diabetes, osteoarthritis, and high blood pressure.

## Emotions change during the interview

A patient can start anxious or guarded and gradually open up when they feel heard. A blunt question can make them defensive, and an apology can help rebuild trust. Some details are volunteered, some take a direct question, and some only come out after the learner has earned enough trust. The on-screen avatar reflects the patient's mood.

![Local preview of the six patient moods: anxious, dismissive, defensive, guarded, open, and reassured](docs/screenshots/emotions.webp)

## Run locally

You’ll need Python 3.12 or newer, `uv`, and Node.js 22.12 or newer. Put `OPENAI_API_KEY` in the repository-root `.env` for patient replies, voice, feedback, and case drafting.

**Terminal 1 · API**, from the repository root

```sh
test -f .env || cp .env.example .env
# Set OPENAI_API_KEY in .env before starting the API.
uv sync --locked
uv run uvicorn backend.app.main:app --reload
```

**Terminal 2 · Frontend**, from the repository root

```sh
cd frontend
npm ci
npm run dev
```

Open [the simulator](http://localhost:5173/patient). For voice, select **Start voice** and grant microphone access. To generate new cases, follow the [Synthea setup](gen_pat/README.md) for Java 17+ and the pinned JAR.

### Project files

- [Case files](cases/) contain the saved patient scenarios.
- [Patient engine](docs/patient_engine.md) covers case generation, prompts, and how answers are tracked.
- [API contract](docs/api_contract.md) documents the backend endpoints.
- [Frontend guide](frontend/README.md) covers frontend setup and voice checks.
