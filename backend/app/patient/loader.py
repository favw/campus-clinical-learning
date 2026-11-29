"""Load and validate case files from cases/."""

import json
from functools import cache
from pathlib import Path

from pydantic import ValidationError

from backend.app.patient.schema import CaseFile

CASES_DIR = Path(__file__).resolve().parents[3] / "cases"


class CaseError(ValueError):
    """A case file is missing, unreadable or invalid."""


def list_cases() -> list[str]:
    return sorted(p.stem for p in CASES_DIR.glob("*.json"))


@cache
def load_case(case_id: str) -> CaseFile:
    path = CASES_DIR / f"{case_id}.json"
    label = f"cases/{path.name}"
    if not path.is_file():
        raise CaseError(
            f"{label}: unknown case id '{case_id}'. Available: {', '.join(list_cases()) or 'none'}"
        )
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        raise CaseError(f"{label}: invalid JSON at line {e.lineno}, column {e.colno}: {e.msg}") from e
    try:
        case = CaseFile.model_validate(data)
    except ValidationError as e:
        raise CaseError(f"{label}: {_format_errors(e)}") from e
    if case.id != path.stem:
        raise CaseError(f"{label}: field 'id' is '{case.id}' but must equal the file name '{path.stem}'")
    return case


def _format_errors(e: ValidationError) -> str:
    # One "field.path: message" per problem, e.g. "facts.3.reveal: Input should be ..."
    parts = [f"{'.'.join(map(str, err['loc'])) or '<root>'}: {err['msg']}" for err in e.errors()]
    return "; ".join(parts)
