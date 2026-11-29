# Patient generation

Install Java 17 or newer and download the pinned Synthea CLI from the repository root.

```sh
curl -fL https://github.com/synthetichealth/synthea/releases/download/v4.0.0/synthea-with-dependencies.jar -o gen_pat/synthea-with-dependencies.jar
python -m gen_pat.synthea --age 50 --sex female --disease type_2_diabetes
```

The command prints the record of one Synthea patient, cut at the day of the diagnosis (no LLM call).

- `synthea.py`: runs Synthea, picks the patient whose diagnosis age is closest to the requested age (±2), keeps only history from before the diagnosis day.
- `record_facts.py`: turns that record into case facts by code (past history, medication, allergies, operations, smoking) and social phrases for the creator.
- `terms.py`: the lay wording tables. Entries not listed there are dropped and logged with `[synthea]`.
- `case_stub.py`: the selectable conditions and the stub for the case creator.

The frontend sends its form to `POST /cases/draft/synthea` (see the [API contract](../docs/api_contract.md#post-casesdraftsynthea-patient-from-a-synthea-record)). How the record becomes a case: `docs/patient_engine.md`.
