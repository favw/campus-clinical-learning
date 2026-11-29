"""Prepare case data and render the patient instructions (wording lives in prompts/patient/system.md.j2)."""

import argparse
from typing import Literal

from backend.app.patient.loader import load_case
from backend.app.patient.schema import CaseFile, Emotion, Fact, Reveal
from backend.app.prompts.render import render

TEMPLATE = "patient/system.md.j2"
Mode = Literal["text", "voice"]  # text = with the JSON reply format section; voice = without (Live)
REVEAL_ORDER: tuple[Reveal, ...] = ("volunteer", "on_ask", "on_specific_ask", "on_trust")


def facts_by_reveal(facts: list[Fact]) -> list[tuple[Reveal, list[Fact]]]:
    groups = [(level, [f for f in facts if f.reveal == level]) for level in REVEAL_ORDER]
    return [(level, fs) for level, fs in groups if fs]


def build_instructions(case: CaseFile, mode: Mode = "text") -> str:
    return render(
        TEMPLATE,
        mode=mode,
        emotions=[e.value for e in Emotion],
        case=case,
        facts_by_reveal=facts_by_reveal(case.facts),
    ).strip()


def build_voice_config(case: CaseFile) -> dict:
    v = case.voice
    return {"voice": v.openai_voice, "instructions": v.base_instructions, "speed": v.speed}


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Print the rendered patient instructions.")
    parser.add_argument("--case", required=True, help="case id, e.g. angina_anxious")
    parser.add_argument("--mode", choices=["text", "voice"], default="text")
    args = parser.parse_args(argv)
    print(build_instructions(load_case(args.case), args.mode))


if __name__ == "__main__":
    main()
