"""Text test mode: chat with a case patient in the terminal (no audio). Same engine as the API.

uv run python -m backend.app.patient.chat --case angina_downplayer
"""

import argparse
import json
import sys
from datetime import UTC, datetime
from pathlib import Path

from dotenv import load_dotenv

from backend.app.api.models import Turn
from backend.app.patient.engine import patient_turn
from backend.app.patient.llm import LLMError, get_llm
from backend.app.patient.loader import CaseError, list_cases, load_case
from backend.app.patient.prompt import build_instructions

LOG_DIR = Path(__file__).resolve().parents[3] / "logs" / "chats"
HELP = "Commands: /reset  /prompt  /quit"


class SessionLog:
    """Append-only JSONL log of one chat session."""

    def __init__(self, case_id: str, model: str):
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
        self.path = LOG_DIR / f"{case_id}_{stamp}.jsonl"
        self.write("session", case=case_id, model=model)

    def write(self, event: str, **data) -> None:
        row = {"ts": datetime.now(UTC).isoformat(timespec="seconds"), "event": event, **data}
        with self.path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Chat with a virtual patient in the terminal.")
    parser.add_argument("--case", required=True, help=f"case id, one of: {', '.join(list_cases())}")
    args = parser.parse_args(argv)

    load_dotenv()
    try:
        case = load_case(args.case)
        llm = get_llm()
    except (CaseError, LLMError) as e:
        print(f"Error: {e}", file=sys.stderr)
        return 2

    turns: list[Turn] = []
    log = SessionLog(case.id, llm.model)
    print(f"{case.title}  |  model: {llm.model}  |  log: {log.path}\n{HELP}\n")
    while True:
        try:
            text = input("You: ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            break
        if not text:
            continue
        if text == "/quit":
            break
        if text == "/prompt":
            print(build_instructions(case))
            continue
        if text == "/reset":
            turns = []
            log.write("reset")
            print("(conversation reset)\n")
            continue
        if text.startswith("/"):
            print(HELP)
            continue

        try:
            r = patient_turn(case, turns, text, llm)
        except LLMError as e:
            log.write("error", student=text, detail=str(e))
            print(f"(error: {e})\n")
            continue
        n = len(turns)
        turns += [Turn(id=n + 1, role="student", text=text), Turn(id=n + 2, role="patient", text=r.reply)]
        log.write("turn", student=text, **r.model_dump())
        revealed = ", ".join(r.revealed_fact_ids) or "-"
        deflected = ", ".join(r.deflected_fact_ids) or "-"
        print(f"{case.patient.name}: {r.reply}")
        print(f"   [{r.current_emotion} | revealed: {revealed} | deflected: {deflected}]\n")

    log.write("end")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
