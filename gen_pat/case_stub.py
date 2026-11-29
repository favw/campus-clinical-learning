from backend.app.api.models import SyntheaDraftRequest
from backend.app.patient.schema import Disease, Fact, SyntheaSource
from gen_pat.record_facts import code_facts
from gen_pat.synthea import generate_brief

# Selectable hidden diagnoses: Synthea name and SNOMED codes
DISEASES: dict[Disease, tuple[str, tuple[str, ...]]] = {
    "appendicitis": ("Appendicitis", ("74400008",)),
    "type_2_diabetes": ("Type 2 diabetes", ("44054006",)),
    "osteoarthritis": ("Osteoarthritis", ("201834006", "239873007", "239872002")),
    "hypertension": ("High blood pressure", ("59621000",)),
}


# Minimum target age and a reliable adult target for the retry.
AGE_PROFILES: dict[Disease, tuple[int, int]] = {
    "appendicitis": (1, 25),
    "type_2_diabetes": (18, 50),
    "osteoarthritis": (30, 60),
    "hypertension": (18, 55),
}


def build_fixed(request: SyntheaDraftRequest) -> tuple[dict, list[Fact], SyntheaSource]:
    """Everything the teacher or Synthea decided: input to the creator calls, never written by the LLM."""
    name, codes = DISEASES[request.disease]
    minimum_age, fallback_age = AGE_PROFILES[request.disease]
    brief = generate_brief(
        request.age,
        request.sex,
        name,
        codes=codes,
        at_appendicitis_onset=request.disease == "appendicitis",
        minimum_age=minimum_age,
        fallback_age=fallback_age,
    )
    source = SyntheaSource(disease=request.disease, record_facts=brief["record_facts"])
    record = source.record_facts
    axes = request.persona_axes
    facts, social = code_facts(record, axes.recall, (axes.personality_primary, axes.personality_secondary))
    fixed = {
        "hidden_diagnosis": record.matched_diagnosis,
        "patient": {
            "name": request.name.strip() or record.name,
            "age": record.age,  # age at diagnosis = on the interview day
            "sex": record.sex,
            "occupation": request.occupation.strip() or None,  # None: the core call writes one
        },
        "interview_year": int(record.interview_date[:4]),
        "persona_axes": axes.model_dump(),
        "start_emotion": request.start_emotion.value,
        "social": social,
    }
    return fixed, facts, source
