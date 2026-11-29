"""Case creator: the LLM writes the person around a fixed Synthea record; the result is validated, then saved."""

import json
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

from pydantic import BaseModel, Field, ValidationError

from backend.app.patient import loader
from backend.app.patient.llm import LLM, LLMError
from backend.app.patient.schema import (
    AttitudeToIllness,
    BiographyAnchor,
    CaseFile,
    ChiefComplaint,
    ConversationBehavior,
    Emotions,
    Fact,
    Ice,
    LiveVoice,
    Personality,
    Situation,
    Strict,
    SyntheaSource,
)
from backend.app.prompts.render import render

TEMPLATE = "creator/system.md.j2"
SCHEMA_VERSION = "0.1"
# OpenAI strict JSON schema does not accept these keywords; validation happens in pydantic afterwards
UNSUPPORTED = ("title", "default", "minimum", "maximum", "minItems", "maxItems", "minLength", "maxLength")


# ---------- What each call may write (fixed values from the form and Synthea are in none of them) ----------


class CoreDraft(Strict):
    family: str
    life_story: str


class CoreDraftWithJob(CoreDraft):  # only when the form left the occupation empty
    occupation: str


class PersonDraft(Strict):
    situation: Situation
    biography_anchors: list[BiographyAnchor] = Field(min_length=2, max_length=5)
    attitude_to_illness: AttitudeToIllness
    conversation_behavior: ConversationBehavior


class PersonaDraft(Strict):
    title: str
    personality: Personality
    ice: Ice


class VoiceDraft(Strict):
    openai_voice: LiveVoice
    base_instructions: str
    speed: float = Field(ge=0.25, le=4.0)


class ActingDraft(Strict):
    emotions: Emotions
    rules: list[str]
    voice: VoiceDraft


class FactsDraft(Strict):
    facts: list[Fact]


class ComplaintDraft(
    FactsDraft
):  # the chief complaint and its cc_ facts come from the call that knows the diagnosis
    chief_complaint: ChiefComplaint


# call -> (output model, allowed fact id prefixes). Round 1: "core" and "facts_complaint" in parallel;
# round 2: the other calls in parallel, on top of the core and the complaint (in the patient's words)
CALLS: dict[str, tuple[type[BaseModel], tuple[str, ...]]] = {
    "facts_complaint": (ComplaintDraft, ("cc_",)),
    "person": (PersonDraft, ()),
    "persona": (PersonaDraft, ()),
    "acting": (ActingDraft, ()),
    "facts_symptoms": (FactsDraft, ("assoc_", "neg_")),
    "facts_family_social": (FactsDraft, ("fam_", "soc_")),
}
SECOND_ROUND = [part for part in CALLS if part != "facts_complaint"]
SEES_DIAGNOSIS = {"core", "facts_complaint", "facts_symptoms", "facts_family_social"}
CODE_ONLY_IDS = {"soc_smoking"}  # smoking comes from the record, never from the LLM

# Medical content the person layer must not contain (whole words or exact phrases, case-insensitive)
MEDICAL_TERMS = (
    "diabetes",
    "diabetic",
    "prediabetes",
    "blood sugar",
    "insulin",
    "asthma",
    "arthritis",
    "osteoarthritis",
    "cancer",
    "tumour",
    "tumor",
    "hypertension",
    "high blood pressure",
    "cholesterol",
    "had a stroke",
    "heart attack",
    "heart disease",
    "epilepsy",
    "seizure",
    "seizures",
    "migraine",
    "migraines",
    "anaemia",
    "anemia",
    "copd",
    "emphysema",
    "appendicitis",
    "appendix",
    "fracture",
    "tablet",
    "tablets",
    "pill",
    "pills",
    "medication",
    "medications",
    "inhaler",
    "injection",
    "injections",
    "prescription",
    "prescribed",
    "surgery",
    "had an operation",
    "diagnosed",
    "diagnosis",
    "x-ray",
    "scan",
    "blood test",
    "allergy",
    "allergies",
    "allergic",
    "chemotherapy",
    "metformin",
    "lisinopril",
    "ibuprofen",
    "aspirin",
    "statin",
    "statins",
    "simvastatin",
    "acetaminophen",
    "paracetamol",
    "antibiotic",
    "antibiotics",
)
MEDICAL = re.compile(
    r"\b(" + "|".join(map(re.escape, sorted(MEDICAL_TERMS, key=len, reverse=True))) + r")\b", re.I
)
CHECKED = {"core": None, "person": None, "persona": ("title", "personality")}  # None = the whole output


def strict_schema(model: type[BaseModel]) -> dict:
    """The model in the form OpenAI structured output needs (every field required, no extras)."""

    def clean(node):
        if isinstance(node, dict):
            for k in UNSUPPORTED:
                node.pop(k, None)
            if "properties" in node:
                node["required"] = list(node["properties"])
                node["additionalProperties"] = False
                for v in node["properties"].values():  # field names (e.g. "title") are not keywords
                    clean(v)
            for k, v in node.items():
                if k != "properties":
                    clean(v)
        elif isinstance(node, list):
            for v in node:
                clean(v)

    schema = model.model_json_schema()
    clean(schema)
    return schema


def medical_hits(part: str, output: dict) -> list[str]:
    """'field: word' for each medical term in the checked text of a call's output."""
    if part not in CHECKED:
        return []
    keys = CHECKED[part]
    checked = {k: v for k, v in output.items() if keys is None or k in keys}

    def leaves(value, path):
        if isinstance(value, str):
            yield path, value
        elif isinstance(value, dict):
            for k, v in value.items():
                yield from leaves(v, f"{path}.{k}" if path else k)
        elif isinstance(value, list):
            for i, v in enumerate(value):
                yield from leaves(v, f"{path}.{i}")

    return [f"{path}: '{m[1]}'" for path, text in leaves(checked, "") for m in MEDICAL.finditer(text)]


def check_fact_id(part: str, fact_id: str) -> None:
    prefixes = CALLS[part][1]
    if not fact_id.startswith(prefixes) or fact_id in CODE_ONLY_IDS:
        raise LLMError(f"{part} returned fact '{fact_id}'; only {'/'.join(prefixes)} facts are allowed there")


def draft_case(
    description: str, llm: LLM, fixed: dict, code_facts: list[Fact], source: SyntheaSource
) -> CaseFile:
    known = [f.model_dump(include={"id", "topic", "truth", "lay_answer"}) for f in code_facts]
    needs_job = fixed["patient"]["occupation"] is None
    request = description.strip() or "Create the patient from the fixed data."

    def ask(
        part: str, model: type[BaseModel], core: dict | None = None, complaint: dict | None = None
    ) -> dict:
        data = {k: v for k, v in fixed.items() if k != "hidden_diagnosis" or part in SEES_DIAGNOSIS}
        context = json.dumps({**data, "facts_from_the_record": known}, ensure_ascii=False, indent=1)
        system = render(
            TEMPLATE,
            part=part,
            context=context,
            core=json.dumps(core, ensure_ascii=False) if core else "",
            complaint=json.dumps(complaint, ensure_ascii=False, indent=1) if complaint else "",
            needs_job=needs_job,
            disease=source.disease,
        )
        messages = [{"role": "system", "content": system}, {"role": "user", "content": request}]
        schema = strict_schema(model)
        call = f"case_{part}"
        output = llm.complete_json(messages, schema, call)
        if hits := medical_hits(part, output):
            # Retry only the part that produced medical content outside the supplied facts.
            fix = f"Your text mentions {', '.join(hits)}. Remove all medical content from these fields."
            output = llm.complete_json([*messages, {"role": "system", "content": fix}], schema, call)
            if hits := medical_hits(part, output):
                raise LLMError(
                    f"The draft has medical content outside the facts: {', '.join(hits)}. Create the patient again."
                )

        def validate_output(candidate: dict) -> BaseModel:
            try:
                return model.model_validate(candidate)
            except ValidationError as exc:
                raise LLMError(f"{part} returned an invalid draft: {exc}") from exc

        validated = validate_output(output)
        if isinstance(validated, FactsDraft):
            try:
                for fact in validated.facts:
                    check_fact_id(part, fact.id)
            except LLMError as exc:
                fix = (
                    f"{exc}. Regenerate this part with the allowed prefixes. "
                    "An absent symptom or feeling well uses neg_, for example neg_current_well_being. "
                    "Omit facts outside this part and do not reuse reserved IDs."
                )
                output = llm.complete_json([*messages, {"role": "system", "content": fix}], schema, call)
                validate_output(output)
                for fact in output["facts"]:
                    check_fact_id(part, fact["id"])
        return output

    with ThreadPoolExecutor(max_workers=len(CALLS)) as pool:
        first = pool.submit(ask, "core", CoreDraftWithJob if needs_job else CoreDraft)
        results = {"facts_complaint": ask("facts_complaint", ComplaintDraft)}
        core = first.result()
        # What the patient says about the complaint, never its clinical background (that could name the diagnosis)
        said = results["facts_complaint"]
        complaint = {
            "chief_complaint": said["chief_complaint"],
            "complaint_facts": [{k: f[k] for k in ("id", "topic", "lay_answer")} for f in said["facts"]],
        }
        later = pool.map(lambda part: ask(part, CALLS[part][0], core, complaint), SECOND_ROUND)
        results |= dict(zip(SECOND_ROUND, later, strict=True))

    facts = merge_facts(code_facts, results)
    persona, person, acting = results["persona"], results["person"], results["acting"]
    data = {
        "schema_version": SCHEMA_VERSION,
        "id": "draft",
        "title": persona["title"],
        "hidden_diagnosis": fixed["hidden_diagnosis"],
        "patient": {**{k: v for k, v in fixed["patient"].items() if v is not None}, **core},
        "persona_axes": fixed["persona_axes"],
        "start_emotion": fixed["start_emotion"],
        **person,
        "personality": persona["personality"],
        "ice": persona["ice"],
        "emotions": acting["emotions"],
        "chief_complaint": results["facts_complaint"]["chief_complaint"],
        "facts": facts,
        "rules": acting["rules"],
        "voice": acting["voice"],
        "avatar": None,
        "synthea": source,
    }
    try:
        return CaseFile.model_validate(data)
    except ValidationError as e:
        raise LLMError(f"model returned an invalid case: {e}") from e


def merge_facts(code_facts: list[Fact], results: dict[str, dict]) -> list[dict]:
    """Code-built facts unchanged plus the LLM's facts; wrong prefixes and duplicate ids fail clearly."""
    owner = {f.id: "the record" for f in code_facts}
    llm_facts: dict[str, list[dict]] = {}
    for part, (_, prefixes) in CALLS.items():
        for fact in results[part].get("facts", []) if prefixes else []:
            fid = fact["id"]
            check_fact_id(part, fid)
            if fid in owner:
                raise LLMError(f"duplicate fact id '{fid}' (from {owner[fid]} and {part})")
            owner[fid] = part
            llm_facts.setdefault(part, []).append(fact)
    record = [f.model_dump() for f in code_facts]
    first = [*llm_facts.get("facts_complaint", []), *llm_facts.get("facts_symptoms", [])]
    return [*first, *record, *llm_facts.get("facts_family_social", [])]


def save_case(case: CaseFile) -> str:
    """Write a new case file; the id comes from the patient's name and never overwrites an existing case."""
    base = re.sub(r"[^a-z0-9]+", "_", case.patient.name.lower()).strip("_") or "patient"
    case_id, n = base, 2
    with TemporaryDirectory(dir=loader.CASES_DIR) as staging:
        staged = Path(staging) / "case.json"
        while True:
            saved = case.model_copy(update={"id": case_id, "schema_version": SCHEMA_VERSION})
            staged.write_text(saved.model_dump_json(indent=2) + "\n", encoding="utf-8")
            path = loader.CASES_DIR / f"{case_id}.json"
            # Publish only complete JSON and let the filesystem resolve competing saves.
            try:
                path.hardlink_to(staged)
            except FileExistsError:
                case_id, n = f"{base}_{n}", n + 1
            else:
                return case_id
