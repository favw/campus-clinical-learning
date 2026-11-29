# Patient engine

A case JSON plus one Jinja2 template become the system instructions for the patient model.

```
cases/<id>.json  ->  loader.py (validate)  ->  prompt.py (prepare data)  ->  prompts/patient/system.md.j2  ->  instructions
```

## Where to change what

| I want to change... | Edit |
|---|---|
| One patient: facts, persona axes, start mood, situation, memories, ICE, triggers, case rules, voice | `cases/<id>.json` |
| Behaviour of all patients: wording, section order, reveal rules, global rules | `prompts/patient/system.md.j2` |
| What a persona axis or recall level means (behaviour text) | `personality_behavior` / `recall_behavior` in `prompts/patient/system.md.j2` |

- `prompt.py` only prepares data: it groups facts by reveal level (`volunteer`, `on_ask`, `on_specific_ask`, `on_trust`) in JSON order and passes the emotion labels.
- All other wording is in the template.
- The template never uses `hidden_diagnosis`, `voice`, `avatar` or `synthea`. Tests check this.
- `StrictUndefined`: a typo or missing field in the template raises an error instead of rendering an empty string.
- Same case in, byte-identical prompt out. This keeps OpenAI prompt caching effective.
- `build_voice_config(case)` gives the voice side `{voice, instructions, speed}`.

## Case fields for the persona

| Field | Meaning | In the prompt |
|---|---|---|
| `persona_axes` | `personality_primary` and optional `personality_secondary` (one of `impatient`, `overanxious`, `distrustful`, `overly_positive`, `verbose`, `neutral`; must differ) and `recall` (`high`/`low`). Axes based on PatientSim (Kyung et al., NeurIPS 2025), behaviour texts are our own. | "How you talk": behaviour text per value; primary first, secondary marked as weaker |
| `start_emotion` | one of the 6 emotion labels | "How you feel": "You start this conversation …" plus its behaviour text |
| `situation` | `setting`, `arrival`, `companion`, `time_pressure`, `wants_from_visit`. Write each as a full present-tense sentence in the second person ("You have waited forty minutes."). | "Right now", joined into one paragraph |
| `biography_anchors` | 2 to 5 `{memory, why_it_matters}`, each a full sentence in the second person | "Who you are", joined into prose |
| `attitude_to_illness` | `past_experiences`, `fears`, `health_knowledge` | "What you believe", after ICE |
| `conversation_behavior` | `open_questions`, `closed_questions` (how they answer each), `quirks` | "How you talk" |
| `personality` | `speech_style`, `humor` | "How you talk" |

Section order: role line, Right now, Who you are, How you talk, Who leads, How you feel (moods, start mood, triggers, gradual change), reactions to rudeness, bad news and apologies, What you believe, What you know, Rules, Reply format (text mode only). Tests check the order.

There is no language-level field: every patient speaks fluent, natural English.

## Synthea record → facts (`gen_pat/`)

```
filter form -> synthea.py (pool, pick, cut at diagnosis) -> record_facts.py (facts by code) -> creator (Stage C)
```

- **Pool and pick:** Synthea returns the closest first diagnosis age within eight years of the target. For an unsupported target age, generation starts at a condition-specific fallback age. If the first pool yields no nearby match, the generator runs one more pool at the fallback age and uses the closest actual diagnosis age in that pool. The draft shows the actual age. An empty fallback pool gives a 422.
- **Interview date = diagnosis date.** Only entries that started before that day are used (conditions, medications, allergies, procedures, the latest smoking observation). Same-day entries count as "not before": that removes the metformin, blood pressure tablets and new diagnoses Synthea records at the diagnosis visit. An entry that stops on or after the interview day counts as still active.
- **Classification** by exact description in `gen_pat/terms.py`, never by guessing: `PAST_HISTORY` -> `pmh_` facts, `SOCIAL` -> phrases for the creator. Everything else (acute infections, dental, admin entries such as "Medication review due") is dropped and logged as `[synthea] dropped ...` in the backend terminal.
- **Merging:** entries with the same lay phrase become one fact dated from the earliest (childhood asthma + the re-coded adult record = "asthma since childhood"; heart attack codes; kidney disease stages). Medication refills merge per drug.
- **Facts built by code** (`reveal: on_ask`, truth = clinical description and date):
  - `pmh_*` past history; one-off events (`EVENTS`: fractures, pregnancies, heart attack, …) are told as past ("in 2012"), other conditions as ongoing ("since 2015") unless resolved.
  - `med_*` medication still taken. High recall: dose form, name, strength, start year ("A tablet called lisinopril, 10 milligrams, since 2019."). Low recall: dose form and purpose from `REASONDESCRIPTION` ("A tablet for my high blood pressure, for a few years now."); without a reason: "Another tablet I take, don't ask me what it's for." A purpose is never invented. Synthea has no dosing frequency, so none is stated.
  - `all_*` active allergies (environmental ones included, "Allergic disposition" skipped) or `all_none`.
  - `proc_*` only for real operations in `OPERATIONS`; routine procedures (screenings, assessments, dental work) are dropped silently.
  - `soc_smoking` from the latest smoking observation; a daily smoker who is `overly_positive` or `distrustful` first says "Now and then."
  - Low recall turns dates into "since I was a child" (started before 16), "a few years", "many years", …
- **Ids** are slugs of the lay phrase (`pmh_high_blood_pressure`, `med_lisinopril`), in a fixed order; a repeated id gets `_2`.

### Edge cases (known, no manual step)

- Patient details in the Synthea export are a snapshot from today, not from the diagnosis date. Only name, sex and age at diagnosis are used; marital status, income and city are not (the LLM writes family and life story to fit the age).
- Type 2 diabetes is found by a blood test at a routine check-up in Synthea, so the record has no presenting complaint. The `cc_` facts come from the LLM (Stage C).
- Osteoarthritis never starts before 30 and type 2 diabetes never before 18 in Synthea: the generator uses a fallback age for requests below those limits.
- High blood pressure uses the first Synthea hypertension diagnosis. The creator writes a first visit prompted by an elevated reading, with no symptoms attributed to it.
- `terms.py` covers the histories seen for the original three conditions (inventory of 340 Synthea patients, 2026-11-28). New descriptions are dropped and logged; medications and allergies without a table entry get wording parsed from the description (also logged for allergies).
- `allergies.csv` is missing when nobody in the pool has an allergy; that counts as no allergies.
- No Synthea data in git: the tests write a small hand-made export (inline in `tests/test_synthea.py`) to a temporary folder; the JAR and real Synthea runs stay out too (runs write to a temporary folder that is deleted afterwards).
- Hospital-only drugs that Synthea leaves open (`NOT_ONGOING`, e.g. alteplase) are left out and logged.

## Creator (`backend/app/patient/creator.py`, `prompts/creator/system.md.j2`)

```
fixed data (form + Synthea + code-built facts) -> core + facts_complaint (parallel) -> person, persona, acting,
facts_symptoms, facts_family_social (parallel, given the core and the complaint) -> merge + validate
```

- **Fixed data** (`gen_pat/case_stub.py: build_fixed`): name (form or Synthea), age at diagnosis, sex, occupation if given, interview year, `persona_axes`, `start_emotion`, social phrases, the code-built facts, the hidden diagnosis. It is rendered into every call as "Fixed patient data"; the hidden diagnosis only into `core` and the three fact calls.
- **Calls and what they may write** (their output schemas contain no fixed field, so nothing is overwritten afterwards):

| Call | Writes |
|---|---|
| `core` | `patient.family`, `patient.life_story` (+ `occupation` only if the form left it empty) |
| `person` | `situation`, `biography_anchors`, `attitude_to_illness`, `conversation_behavior` |
| `persona` | `title`, `personality`, `ice` (fitting the complaint) |
| `acting` | `emotions.triggers` (3 to 5, incl. insult and frightening news), `rules`, `voice` (`openai_voice` limited to the Live voices) |
| `facts_complaint` | `chief_complaint` (lay phrasing, opening line) and its `cc_` facts for the hidden diagnosis; fixed ids `cc_character`, `cc_onset`, … for the review checklist |
| `facts_symptoms` | `assoc_` and `neg_` facts, not repeating the complaint |
| `facts_family_social` | `fam_` and `soc_` facts (never `soc_smoking`, it comes from the record) |

- **The complaint comes from the call that knows the diagnosis.** The second-round calls get it as "The complaint": the chief complaint and the `cc_` facts' topic and lay answer, never their clinical `truth`, so the diagnosis cannot leak into the person, persona or acting parts. (Before, `persona` guessed the complaint without the diagnosis, e.g. chest tightness for a type 2 diabetes patient.)
- **Validation** (502 with a clear message, nothing saved): each call's output must match its model, the merged case must validate as `CaseFile`; a fact id outside the call's prefixes or a duplicate id (also against the code-built facts) fails.
- **Medical words** (`MEDICAL_TERMS`, whole words or exact phrases, case-insensitive) are not allowed in `core`, `person` and the persona `title` and `personality`. On a hit only that call is retried once, with "Your text mentions …. Remove all medical content from these fields."; a second hit is a 502. Not checked: ICE (the patient's own idea may name an illness), triggers, rules, facts. Words that are too common ("doctor", "hospital", "anxious", "medicine", "broken") are not on the list.
- **Model:** `GENERATE_MODEL` and `GENERATE_BASE_URL`, falling back to `CHAT_MODEL` and `OPENAI_BASE_URL`; no reply token cap.

Known limits (no manual step): the word list cannot catch every medical mention and may in rare cases flag a harmless sentence (then the retry or a new draft fixes it). That ICE concerns only refer to existing facts, and that family size matches the pregnancies in the record, is only guided by the prompt.

## Modes

`build_instructions(case, mode)`:
- `text` (default): the full prompt plus a final "Reply format" section explaining the JSON fields. Used by `/message`, the terminal chat and evals.
- `voice`: the same prompt without that section, for the Live voice session.

The voice prompt is an exact prefix of the text prompt, so prompt caching works for both. A test checks this.

## Emotion labels

`Emotion` in `backend/app/patient/schema.py` is the single list (`backend/app/api/models.py` re-exports it). The frontend and backend use only these labels:

| Label | Meaning |
|---|---|
| `dismissive` | brushing it all off |
| `guarded` | holding back |
| `defensive` | irritated, feeling judged or lost by jargon |
| `open` | trusting, sharing more |
| `anxious` | worried, wanting reassurance |
| `reassured` | calmer, feeling listened to |

The descriptions shown to the model live in the template. If a label has no description there, rendering fails.

## One patient turn

`engine.patient_turn(case, turns, message, llm)` is used by both the API (`POST /sessions/{id}/message`) and the terminal chat.

- **Messages sent:** system = the rendered prompt, then the history (student → `user`, patient → `assistant`), then the new message.
- **Structured output:** the model must return `{reply, current_emotion, revealed_fact_ids, deflected_fact_ids}`. The JSON schema only allows this case's fact ids and the 6 emotion labels. The template's "Reply format" section explains the fields.
- **Cleanup on the server:** duplicates are removed, and an id in both lists counts as revealed only. An empty or invalid reply raises `LLMError`, which the API returns as 502.
- `TurnTags` (emotion plus fact ids) is a separate model, and `PatientReply` extends it with `reply`. In voice mode a transcript tagger can later produce the same `TurnTags`.
- `llm.py` is the only place that calls OpenAI. Tests replace it with a fake.
- **Local testing:** set `OPENAI_BASE_URL=http://localhost:11434/v1` (Ollama), any placeholder `OPENAI_API_KEY`, and an Ollama model as `CHAT_MODEL`.
  - Ollama's OpenAI-compatible API lists `response_format`, and its structured-outputs example sends the same `json_schema` payload we use.
  - It is not tested here, and Ollama may not enforce the schema as strictly as OpenAI. Invalid output still returns a 502.

## Run the API

```
uv run uvicorn backend.app.main:app --reload    # http://localhost:8000/cases
```

## See the rendered prompt

```
uv run python -m backend.app.patient.prompt --case angina_anxious
uv run python -m backend.app.patient.chat --case angina_downplayer   # after the keys are set; then type /prompt
```

Chat commands: `/reset`, `/prompt`, `/quit`. Sessions are saved as JSONL in `logs/chats/` (git-ignored).

## Tests

`uv run pytest` needs no API key. Tests run against `tests/fixtures/cases/fixture_patient.json` (set in `tests/conftest.py`); `test_real_case_files_validate` checks the real `cases/*.json` against the schema.
