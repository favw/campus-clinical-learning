from pathlib import Path

import pytest

from backend.app.patient import loader

FIXTURE_CASES = Path(__file__).parent / "fixtures" / "cases"
FIXTURE_ID = "fixture_patient"


@pytest.fixture(autouse=True)
def fixture_cases(monkeypatch):
    # Tests use the fixture case, not the real cases/ (those change with the patient pipeline)
    monkeypatch.setattr(loader, "CASES_DIR", FIXTURE_CASES)
    loader.load_case.cache_clear()
    yield
    loader.load_case.cache_clear()
