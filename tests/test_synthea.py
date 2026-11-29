from pathlib import Path
from types import SimpleNamespace

import pytest

from backend.app.patient.schema import Fact, SyntheaRecord
from gen_pat import synthea
from gen_pat.record_facts import classify, code_facts, unique
from gen_pat.synthea import FILES, pick_patient, read_rows, record_at_diagnosis

T2D = ("44054006",)

# Small hand-made Synthea export (not real output): p1 has type 2 diabetes at 50, p2 at 40, p3 at 52
CSV = {
    "patients": """\
Id,BIRTHDATE,DEATHDATE,FIRST,LAST,GENDER
p1,1970-03-10,,Maria,Lopez,F
p2,1975-01-01,,Ann,Berg,F
p3,1968-01-01,,Eve,Kim,F
""",
    "conditions": """\
START,STOP,PATIENT,CODE,DESCRIPTION
1975-05-01,1988-06-01,p1,233678006,Childhood asthma (disorder)
1988-06-01,,p1,195967001,Asthma (disorder)
1990-07-01,1990-09-01,p1,1,Fracture of forearm (disorder)
2000-02-01,,p1,2,Miscarriage in first trimester (disorder)
2010-01-01,2012-01-01,p1,3,Part-time employment (finding)
2015-01-01,,p1,714628002,Prediabetes (finding)
2016-01-01,,p1,55822004,Hyperlipidemia (disorder)
2018-01-01,,p1,4,Mystery untagged entry
2019-06-01,2020-06-01,p1,5,Full-time employment (finding)
2019-06-01,2019-06-01,p1,6,Medication review due (situation)
2020-06-01,,p1,59621000,Essential hypertension (disorder)
2020-06-01,,p1,44054006,Diabetes mellitus type 2 (disorder)
2015-02-01,,p2,44054006,Diabetes mellitus type 2 (disorder)
2020-03-01,,p3,44054006,Diabetes mellitus type 2 (disorder)
""",
    "medications": """\
START,STOP,PATIENT,DESCRIPTION,REASONDESCRIPTION
1990-01-01T09:00:00Z,,p1,120 ACTUAT fluticasone propionate 0.044 MG/ACTUAT Metered Dose Inhaler [Flovent],Childhood asthma (disorder)
2010-01-01T09:00:00Z,2011-01-01T09:00:00Z,p1,Ibuprofen 400 MG Oral Tablet [Ibu],
2016-03-01T09:00:00Z,2017-03-01T09:00:00Z,p1,Simvastatin 10 MG Oral Tablet,Hyperlipidemia (disorder)
2017-03-01T09:00:00Z,,p1,Simvastatin 10 MG Oral Tablet,Hyperlipidemia (disorder)
2017-05-01T09:00:00Z,,p1,Alteplase 100 MG Injection,
2018-01-01T09:00:00Z,,p1,doxycycline hyclate 100 MG,
2019-01-01T09:00:00Z,,p1,Naproxen sodium 220 MG Oral Tablet,
2019-02-01T09:00:00Z,,p1,Unknownium 5 MG Oral Capsule,
2020-06-01T09:00:00Z,,p1,24 HR Metformin hydrochloride 500 MG Extended Release Oral Tablet,Diabetes mellitus type 2 (disorder)
""",
    "allergies": """\
START,STOP,PATIENT,DESCRIPTION
1972-01-01,,p1,Mold (organism)
1972-01-01,,p1,Allergic disposition (finding)
1975-01-01,1980-01-01,p1,Peanut (substance)
1980-01-01,,p1,Strange thing (substance)
""",
    "procedures": """\
START,STOP,PATIENT,DESCRIPTION
1985-04-01T10:00:00Z,1985-04-01T11:00:00Z,p1,Excision of appendix (procedure)
2002-09-01T10:00:00Z,2002-09-01T11:00:00Z,p1,Cesarean section (procedure)
2019-06-01T10:00:00Z,2019-06-01T10:15:00Z,p1,Depression screening (procedure)
""",
    "observations": """\
DATE,PATIENT,CODE,DESCRIPTION,VALUE
2018-06-01T10:00:00Z,p1,72166-2,Tobacco smoking status,Never smoked tobacco (finding)
2019-06-01T10:00:00Z,p1,72166-2,Tobacco smoking status,Smokes tobacco daily (finding)
2020-06-01T10:00:00Z,p1,72166-2,Tobacco smoking status,Ex-smoker (finding)
2020-06-01T10:00:00Z,p1,4548-4,Hemoglobin A1c/Hemoglobin.total in Blood,7.1
""",
}
EXPORT: Path  # set by the export fixture: <tmp>/full and <tmp>/no_allergies


@pytest.fixture(scope="module", autouse=True)
def export(tmp_path_factory):
    # Written at test time, so no Synthea-like data is kept in the repo
    global EXPORT
    EXPORT = tmp_path_factory.mktemp("synthea")
    for folder in ("full", "no_allergies"):
        (EXPORT / folder).mkdir()
        for name, text in CSV.items():
            if folder == "full" or name != "allergies":
                (EXPORT / folder / f"{name}.csv").write_text(text, encoding="utf-8")


def rows(folder: str = "full") -> dict[str, list[dict]]:
    return {name: read_rows(EXPORT / folder, name) for name in FILES}


def record(folder: str = "full") -> SyntheaRecord:
    data = rows(folder)
    patient, diagnosis = pick_patient(data, 50, T2D, "Type 2 diabetes")
    return SyntheaRecord.model_validate(record_at_diagnosis(data, patient, diagnosis, "female"))


def answers(recall: str, personalities=("neutral", None)) -> dict[str, Fact]:
    facts, _ = code_facts(record(), recall, personalities)
    return {f.id: f for f in facts}


# ---------- patient pick and cut at the diagnosis ----------


@pytest.mark.parametrize(
    ("age", "patient"), [(50, "Maria Lopez"), (52, "Eve Kim"), (41, "Ann Berg"), (48, "Maria Lopez")]
)
def test_pick_closest_diagnosis_age_within_two_years(age, patient):
    data = rows()
    picked, diagnosis = pick_patient(data, age, T2D, "Type 2 diabetes")
    assert f"{picked['FIRST']} {picked['LAST']}" == patient
    assert diagnosis["CODE"] == "44054006"


def test_no_patient_in_window_is_a_clear_error():
    with pytest.raises(
        ValueError,
        match=r"No Synthea patient with Type 2 diabetes diagnosed at age 46±2 in a pool of 3\. Try another age\.",
    ):
        pick_patient(rows(), 46, T2D, "Type 2 diabetes")


def test_generate_brief_uses_closest_nearby_diagnosis_from_first_pool(monkeypatch):
    calls = []

    def run(age, *_args):
        calls.append(age)
        return rows()

    monkeypatch.setattr(synthea, "run_synthea", run)
    brief = synthea.generate_brief(46, "female", "Type 2 diabetes", codes=T2D)
    assert brief["record_facts"]["age"] == 50
    assert calls == [46]


def test_generate_brief_retries_at_a_fallback_age(monkeypatch):
    calls = []

    def run(age, *_args):
        calls.append(age)
        return rows() if age == 50 else {key: [] for key in FILES}

    monkeypatch.setattr(synthea, "run_synthea", run)
    brief = synthea.generate_brief(70, "female", "Type 2 diabetes", codes=T2D, fallback_age=50)
    assert brief["record_facts"]["age"] == 52
    assert calls == [70, 50]


def test_generate_brief_skips_unsupported_starting_age(monkeypatch):
    def run(age, *_args):
        assert age == 50
        return rows()

    monkeypatch.setattr(synthea, "run_synthea", run)
    brief = synthea.generate_brief(12, "female", "Type 2 diabetes", codes=T2D, minimum_age=18, fallback_age=50)
    assert brief["record_facts"]["age"] == 50


def test_record_is_cut_at_the_diagnosis_day():
    r = record()
    assert (r.name, r.age, r.sex, r.interview_date) == ("Maria Lopez", 50, "female", "2020-06-01")
    assert r.matched_diagnosis == "Diabetes mellitus type 2 (disorder)"
    descriptions = {e.description for e in r.conditions}
    assert "Essential hypertension (disorder)" not in descriptions  # same day = not before
    assert "Diabetes mellitus type 2 (disorder)" not in descriptions
    assert not any("Metformin" in e.description for e in r.prescriptions)
    assert r.smoking_status == "Smokes tobacco daily (finding)"  # the same-day observation is not used
    employment = next(e for e in r.conditions if e.description == "Full-time employment (finding)")
    assert employment.stop == ""  # stopped on the diagnosis day = still active before it


def test_missing_allergies_file_means_no_allergies():
    r = record("no_allergies")
    assert r.allergies == []
    facts, _ = code_facts(r, "high", ("neutral", None))
    assert [f.lay_answer for f in facts if f.id.startswith("all_")] == ["None that I know of."]


# ---------- classification ----------


def test_conditions_sorted_into_history_social_and_dropped():
    history, social, dropped = classify(record())
    assert list(history) == [
        "asthma",
        "a broken arm",
        "a miscarriage",
        "slightly high blood sugar",
        "high cholesterol",
    ]
    assert social == ["works full time"]  # part-time work ended before the interview
    assert dropped == ["Medication review due (situation)", "Mystery untagged entry"]


def test_childhood_asthma_and_its_recoding_are_one_fact():
    history, _, _ = classify(record())
    asthma = history["asthma"]
    assert asthma["start"] == "1975-05-01" and asthma["active"]
    assert asthma["descriptions"] == ["Childhood asthma (disorder)", "Asthma (disorder)"]


# ---------- code-built facts ----------

HIGH = {
    "pmh_asthma": "Asthma, since 1975.",
    "pmh_broken_arm": "A broken arm, in 1990.",
    "pmh_miscarriage": "A miscarriage, in 2000.",
    "pmh_slightly_high_blood_sugar": "Slightly high blood sugar, since 2015.",
    "pmh_high_cholesterol": "High cholesterol, since 2016.",
    "med_fluticasone": "An inhaler called fluticasone, since 1990.",
    "med_simvastatin": "A tablet called simvastatin, 10 milligrams, since 2016.",
    "med_doxycycline": "A medicine called doxycycline, 100 milligrams, since 2018.",
    "med_naproxen": "A tablet called naproxen, 220 milligrams, since 2019.",
    "med_unknownium": "A capsule called unknownium, 5 milligrams, since 2019.",
    "all_mould": "I'm allergic to mould. I've known since 1972.",
    "all_strange_thing": "I'm allergic to strange thing. I've known since 1980.",
    "proc_appendix_out": "I had my appendix out in 1985.",
    "proc_caesarean_section": "I had a caesarean section in 2002.",
    "soc_smoking": "Yes, every day.",
}
LOW = {
    "pmh_asthma": "Asthma, since I was a child.",
    "pmh_broken_arm": "A broken arm, many years ago.",
    "pmh_miscarriage": "A miscarriage, many years ago.",
    "pmh_slightly_high_blood_sugar": "Slightly high blood sugar, for a few years now.",
    "pmh_high_cholesterol": "High cholesterol, for a few years now.",
    "med_fluticasone": "An inhaler for my asthma, for many years now.",
    "med_simvastatin": "A tablet for my high cholesterol, for a few years now.",
    "med_doxycycline": "Another medicine I take, don't ask me what it's for.",
    "med_naproxen": "Another tablet I take, don't ask me what it's for.",
    "med_unknownium": "Another capsule I take, don't ask me what it's for.",
    "all_mould": "I'm allergic to mould.",
    "all_strange_thing": "I'm allergic to strange thing.",
    "proc_appendix_out": "I had my appendix out when I was a child.",
    "proc_caesarean_section": "I had a caesarean section many years ago.",
    "soc_smoking": "Yes, every day.",
}


@pytest.mark.parametrize(("recall", "expected"), [("high", HIGH), ("low", LOW)])
def test_every_code_built_fact_in_both_recall_variants(recall, expected):
    facts = answers(recall)
    assert list(facts) == list(
        expected
    )  # deterministic order: history, medication, allergies, operations, smoking
    assert {i: f.lay_answer for i, f in facts.items()} == expected
    assert all(f.reveal == "on_ask" for f in facts.values())


def test_facts_keep_the_clinical_truth():
    facts = answers("high")
    assert (
        facts["med_simvastatin"].truth
        == "Simvastatin 10 MG Oral Tablet, since 2016-03-01 (for: Hyperlipidemia (disorder))"
    )
    assert facts["pmh_broken_arm"].truth == "Fracture of forearm (disorder), since 1990-07-01 (resolved)"


def test_ids_are_deterministic_and_unique():
    first, second = answers("high"), answers("high")
    assert list(first) == list(second)
    fact = Fact(id="pmh_x", topic="x", truth="x", lay_answer="x", reveal="on_ask")
    assert [f.id for f in unique([fact, fact, fact])] == ["pmh_x", "pmh_x_2", "pmh_x_3"]


@pytest.mark.parametrize(
    ("personalities", "downplayed"),
    [
        (("overly_positive", None), "Now and then."),
        (("neutral", "distrustful"), "Now and then."),
        (("impatient", "verbose"), None),
    ],
)
def test_smoking_downplayed_for_overly_positive_or_distrustful(personalities, downplayed):
    assert answers("high", personalities)["soc_smoking"].downplayed_answer == downplayed


def test_non_smoker_is_never_downplayed():
    r = record().model_copy(update={"smoking_status": "Ex-smoker (finding)"})
    facts, _ = code_facts(r, "high", ("overly_positive", None))
    smoking = next(f for f in facts if f.id == "soc_smoking")
    assert (smoking.lay_answer, smoking.downplayed_answer) == ("I used to, but I stopped.", None)


def test_left_out_entries_are_logged(capsys):
    code_facts(record(), "high", ("neutral", None))
    out = capsys.readouterr().out
    assert (
        "[synthea] dropped 2 condition(s) not in terms.py: Medication review due (situation); Mystery untagged entry"
        in out
    )
    assert "[synthea] left out hospital-only medication: Alteplase 100 MG Injection" in out
    assert "[synthea] allergy wording parsed from the description: Strange thing (substance)" in out
    assert "Depression screening" not in out  # routine procedures are dropped silently


# ---------- the Java call (mocked) ----------


@pytest.fixture
def java(monkeypatch, tmp_path):
    jar = tmp_path / "synthea.jar"
    jar.write_bytes(b"")
    monkeypatch.setattr(synthea, "JAR", jar)
    monkeypatch.setattr(synthea, "appendicitis_module", lambda directory, age: directory.mkdir())
    calls = []

    def run(args, **kwargs):
        calls.append(args)
        out = (
            Path(next(a for a in args if a.startswith("--exporter.baseDirectory=")).split("=", 1)[1]) / "csv"
        )
        out.mkdir(parents=True)
        (out / "patients.csv").write_text("Id,BIRTHDATE\n", encoding="utf-8")
        return SimpleNamespace(stderr="", returncode=0, check_returncode=lambda: None)

    monkeypatch.setattr(synthea.subprocess, "run", run)
    return calls


def test_java_arguments_for_a_kept_condition(java):
    result = synthea.run_synthea(50, "male", "Type 2 diabetes", T2D, False, synthea.POOL)
    args = java[0]
    assert args[args.index("-p") + 1] == "30"
    assert args[args.index("-a") + 1] == "48-60"
    assert args[args.index("-g") + 1] == "M"
    assert "-k" in args and "-s" not in args  # keep module, random seed
    assert "--generate.append_numbers_to_person_names=false" in args
    assert "--generate.only_alive_patients=true" in args
    assert (
        "--exporter.csv.included_files=patients,conditions,medications,allergies,procedures,observations"
        in args
    )
    assert result["allergies"] == [] and result["patients"] == []


def test_java_arguments_for_appendicitis(java):
    synthea.run_synthea(30, "female", "Appendicitis", ("74400008",), True, synthea.POOL)
    args = java[0]
    assert args[args.index("-a") + 1] == "31-31"
    assert "-d" in args and "-k" not in args


def test_synthea_without_a_match_is_a_value_error(java, monkeypatch):
    monkeypatch.setattr(
        synthea.subprocess,
        "run",
        lambda args, **kw: SimpleNamespace(
            stderr="Failed to produce a matching patient after 150 attempts", returncode=1
        ),
    )
    with pytest.raises(ValueError, match="Try another age"):
        synthea.run_synthea(50, "male", "Type 2 diabetes", T2D, False, synthea.POOL)
