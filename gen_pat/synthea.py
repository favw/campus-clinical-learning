"""Run Synthea and cut the record at the diagnosis: the interview happens on the day of the diagnosis."""

import argparse
import csv
import json
import subprocess
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

JAR = Path(__file__).with_name("synthea-with-dependencies.jar")
POOL = 30  # one Java run generates this many; one is used, the rest go with the temp folder
AGE_WINDOW = 2  # diagnosis age may differ this much from the requested age
FALLBACK_WINDOW = 8
AGE_SPAN = 10  # generate patients aged (age - AGE_WINDOW) to (age + AGE_SPAN) today
TIMEOUT = 300  # seconds
SMOKING_LOINC = "72166-2"
FILES = ("patients", "conditions", "medications", "allergies", "procedures", "observations")
FLAGS = [
    "--generate.only_alive_patients=true",
    "--generate.append_numbers_to_person_names=false",
    "--exporter.fhir.export=false",
    "--exporter.csv.export=true",
    f"--exporter.csv.included_files={','.join(FILES)}",
    "--exporter.years_of_history=0",  # 0 = whole history
]


class AgeMatchError(ValueError):
    """The simulation ran but no patient matched the age and diagnosis."""


def age_at(birth: date, on: date) -> int:
    return on.year - birth.year - ((on.month, on.day) < (birth.month, birth.day))


def appendicitis_module(directory: Path, age: int) -> None:
    with ZipFile(JAR) as jar:
        module = json.loads(jar.read("modules/appendicitis.json"))
    module["states"]["Initial"] = {"type": "Initial", "direct_transition": "Requested_Age"}
    module["states"]["Requested_Age"] = {
        "type": "Guard",
        "allow": {"condition_type": "Age", "operator": ">=", "quantity": age, "unit": "years"},
        "direct_transition": "Appendicitis_Symptom1",
    }
    directory.mkdir()
    (directory / "appendicitis.json").write_text(json.dumps(module), encoding="utf-8")


def keep_module(path: Path, codes: tuple[str, ...], condition: str) -> None:
    rule = {
        "condition_type": "Active Condition",
        "codes": [{"system": "SNOMED-CT", "code": code, "display": condition} for code in codes],
    }
    module = {
        "name": "Keep matching patient",
        "states": {
            "Initial": {
                "type": "Initial",
                "conditional_transition": [
                    {"condition": rule, "transition": "Keep"},
                    {"transition": "Reject"},
                ],
            },
            "Keep": {"type": "Terminal"},
            "Reject": {"type": "Terminal"},
        },
    }
    path.write_text(json.dumps(module), encoding="utf-8")


def read_rows(directory: Path, name: str) -> list[dict]:
    path = directory / f"{name}.csv"
    if not path.is_file():  # e.g. allergies.csv when nobody in the pool has an allergy
        return []
    with path.open(encoding="utf-8", newline="") as file:
        return list(csv.DictReader(file))


def run_synthea(
    age: int, sex: str, condition: str, codes: tuple[str, ...], at_appendicitis_onset: bool, population: int
) -> dict[str, list[dict]]:
    if not JAR.is_file():
        raise FileNotFoundError("Download the Synthea JAR using the instructions in gen_pat/README.md.")
    with TemporaryDirectory() as output:
        if at_appendicitis_onset:
            # The rewritten module starts the episode once the patient reaches the requested age
            module_dir = Path(output) / "modules"
            appendicitis_module(module_dir, age)
            ages, extra = f"{age + 1}-{age + 1}", ["-d", str(module_dir)]
        else:
            keep_path = Path(output) / "keep.json"
            keep_module(keep_path, codes, condition)
            ages = f"{max(age - AGE_WINDOW, 0)}-{age + AGE_SPAN}"
            extra = ["-k", str(keep_path), "--generate.max_attempts_to_keep_patient=150"]
        gender = {"female": "F", "male": "M"}[sex]
        process = subprocess.run(
            [
                "java",
                "-jar",
                str(JAR),
                "-p",
                str(population),
                "-a",
                ages,
                "-g",
                gender,
                "-r",
                date.today().strftime("%Y%m%d"),
                *extra,
                *FLAGS,
                f"--exporter.baseDirectory={output}",
            ],
            capture_output=True,
            text=True,
            timeout=TIMEOUT,
        )
        if process.returncode != 0 and "Failed to produce a matching patient after" in process.stderr:
            raise AgeMatchError(
                f"Synthea produced no patient with {condition} for this age and sex. Try another age."
            )
        process.check_returncode()
        return {name: read_rows(Path(output) / "csv", name) for name in FILES}


def pick_patient(
    rows: dict[str, list[dict]], age: int, codes: tuple[str, ...], condition: str, *, window: int = AGE_WINDOW
) -> tuple[dict, dict]:
    """The patient whose first matching diagnosis is closest to the requested age (within the age window)."""
    first: dict[str, dict] = {}
    for row in rows["conditions"]:
        if row["CODE"] in codes and (
            row["PATIENT"] not in first or row["START"] < first[row["PATIENT"]]["START"]
        ):
            first[row["PATIENT"]] = row
    best = None
    for patient in rows["patients"]:
        diagnosis = first.get(patient["Id"])
        if not diagnosis:
            continue
        on = date.fromisoformat(diagnosis["START"][:10])
        distance = abs(age_at(date.fromisoformat(patient["BIRTHDATE"]), on) - age)
        if distance <= window and (best is None or distance < best[0]):
            best = (distance, patient, diagnosis)
    if best is None:
        raise AgeMatchError(
            f"No Synthea patient with {condition} diagnosed at age {age}±{window} "
            f"in a pool of {len(rows['patients'])}. Try another age."
        )
    return best[1], best[2]


def history_before(rows: list[dict], patient_id: str, cutoff: str, *, reason: bool = False) -> list[dict]:
    # Same-day entries count as "not before"; stop stays empty when the entry was still active on the cutoff day
    return [
        {
            "description": row["DESCRIPTION"],
            "start": row["START"],
            "stop": row["STOP"] if row["STOP"] and row["STOP"][:10] < cutoff else "",
            **({"reason": row.get("REASONDESCRIPTION") or None} if reason else {}),
        }
        for row in rows
        if row["PATIENT"] == patient_id and row["START"][:10] < cutoff
    ]


def record_at_diagnosis(rows: dict[str, list[dict]], patient: dict, diagnosis: dict, sex: str) -> dict:
    pid, cutoff = patient["Id"], diagnosis["START"][:10]
    smoking = [
        o
        for o in rows["observations"]
        if o["PATIENT"] == pid and o["CODE"] == SMOKING_LOINC and o["DATE"][:10] < cutoff
    ]
    return {
        "name": f"{patient['FIRST']} {patient['LAST']}".strip(),
        "age": age_at(date.fromisoformat(patient["BIRTHDATE"]), date.fromisoformat(cutoff)),
        "sex": sex,
        "interview_date": cutoff,
        "matched_diagnosis": diagnosis["DESCRIPTION"],
        "conditions": history_before(rows["conditions"], pid, cutoff),
        "prescriptions": history_before(rows["medications"], pid, cutoff, reason=True),
        "allergies": history_before(rows["allergies"], pid, cutoff),
        "procedures": history_before(rows["procedures"], pid, cutoff),
        "smoking_status": max(smoking, key=lambda o: o["DATE"])["VALUE"] if smoking else None,
    }


def generate_brief(
    age: int,
    sex: str,
    condition: str,
    *,
    codes: tuple[str, ...],
    at_appendicitis_onset: bool = False,
    population: int = POOL,
    minimum_age: int = 1,
    fallback_age: int = 55,
) -> dict:
    def simulate(target: int, preferred: int, window: int) -> tuple[dict, dict, dict]:
        rows = run_synthea(target, sex, condition, codes, at_appendicitis_onset, population)
        patient, diagnosis = pick_patient(rows, preferred, codes, condition, window=window)
        return rows, patient, diagnosis

    target = age if minimum_age <= age <= 90 else fallback_age
    try:
        rows, patient, diagnosis = simulate(target, target, FALLBACK_WINDOW)
    except AgeMatchError:
        rows, patient, diagnosis = simulate(fallback_age, target, 120)
    return {"condition": condition, "record_facts": record_at_diagnosis(rows, patient, diagnosis, sex)}


def main():
    from gen_pat.case_stub import AGE_PROFILES, DISEASES

    parser = argparse.ArgumentParser(description="Generate a Synthea record cut at the diagnosis date.")
    parser.add_argument("--age", type=int, required=True)
    parser.add_argument("--sex", choices=("female", "male"), required=True)
    parser.add_argument("--disease", choices=sorted(DISEASES), required=True)
    args = parser.parse_args()
    name, codes = DISEASES[args.disease]
    minimum_age, fallback_age = AGE_PROFILES[args.disease]
    try:
        brief = generate_brief(
            args.age,
            args.sex,
            name,
            codes=codes,
            at_appendicitis_onset=args.disease == "appendicitis",
            minimum_age=minimum_age,
            fallback_age=fallback_age,
        )
    except subprocess.CalledProcessError as exc:
        parser.exit(1, f"Synthea failed: {(exc.stderr or exc.stdout).strip()}\n")
    except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
        parser.exit(1, f"{exc}\n")
    print(json.dumps(brief, indent=2))


if __name__ == "__main__":
    main()
