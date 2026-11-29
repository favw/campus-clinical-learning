"""Facts built from the Synthea record by code, no LLM: past history, medication, allergies, operations, smoking."""

import re

from backend.app.patient.schema import Fact, PersonalityType, Recall, SyntheaHistoryEntry, SyntheaRecord
from gen_pat import terms

UNITS = {"MG": "milligram", "MCG": "microgram", "UNT": "unit"}
DOWNPLAY_SMOKING: set[str] = {"overly_positive", "distrustful"}


def log(message: str) -> None:
    print(f"[synthea] {message}", flush=True)


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", re.sub(r"^(a|an|the|my) ", "", text.lower())).strip("_")[:40].strip("_")


def article(noun: str) -> str:
    return f"{'an' if noun[0] in 'aeiou' else 'a'} {noun}"


def cap(text: str) -> str:
    return text[:1].upper() + text[1:]


def when(start: str, record: SyntheaRecord, recall: Recall, *, ongoing: bool) -> str:
    """'since 2015' / 'in 2012' (high recall) or 'for a few years now' / 'a few years ago' (low recall)."""
    years = int(record.interview_date[:4]) - int(start[:4])
    if recall == "high":
        return f"since {start[:4]}" if ongoing else f"in {start[:4]}"
    if record.age - years < 16:
        return "since I was a child" if ongoing else "when I was a child"
    span = (
        "a few months"
        if years == 0
        else "about a year"
        if years == 1
        else "a couple of years"
        if years <= 3
        else "a few years"
        if years <= 7
        else "many years"
    )
    return f"for {span} now" if ongoing else f"{span} ago"


def merge(entries: list[SyntheaHistoryEntry], key) -> dict[str, dict]:
    # One item per key: earliest start, still active if any entry is (e.g. childhood + re-coded adult asthma)
    merged: dict[str, dict] = {}
    for e in sorted(entries, key=lambda e: e.start):
        item = merged.setdefault(
            key(e), {"start": e.start, "active": False, "descriptions": [], "reason": e.reason}
        )
        item["active"] |= not e.stop
        if e.description not in item["descriptions"]:
            item["descriptions"].append(e.description)
    return merged


def classify(record: SyntheaRecord) -> tuple[dict[str, dict], list[str], list[str]]:
    """Conditions -> (past history by lay phrase, active social phrases, dropped descriptions)."""
    known = [e for e in record.conditions if e.description in terms.PAST_HISTORY]
    social = [e for e in record.conditions if e.description in terms.SOCIAL and not e.stop]
    dropped = sorted({e.description for e in record.conditions} - set(terms.PAST_HISTORY) - set(terms.SOCIAL))
    phrases = list(dict.fromkeys(terms.SOCIAL[e.description] for e in sorted(social, key=lambda e: e.start)))
    return merge(known, lambda e: terms.PAST_HISTORY[e.description]), phrases, dropped


def drug(description: str) -> tuple[str, str | None, str | None]:
    """(lay name, strength, dose form) from a Synthea medication description."""
    if description.startswith("{") and " Pack" in description:
        return terms.PILL_PACK, None, None
    form = next((lay for word, lay in terms.FORMS if word in description.lower()), None)
    match = None if " / " in description else re.search(r"(\d+(?:\.\d+)?) (MG|MCG|UNT)\b(?!/)", description)
    strength = None
    if match:
        unit = UNITS[match[2]]
        strength = f"{match[1]} {unit}{'' if match[1] == '1' else 's'}"
    name = terms.DRUG_NAMES.get(description)
    if not name:
        text = re.sub(r"\[.*?\]", "", description)
        text = re.sub(r"^(NDA\d+ )?((\d+(\.\d+)? )?(HR|DAY|ACTUAT|ML) )+", "", text, flags=re.IGNORECASE)
        words = re.split(r" \d", text, maxsplit=1)[0].lower().split()
        name = " ".join(w for w in words if w not in terms.SALTS)
    return name, strength, form


def purpose(reason: str | None) -> str | None:
    lay = terms.PAST_HISTORY.get(reason or "")
    return re.sub(r"^(a|an) ", "", lay) if lay else None  # "a broken arm" -> "my broken arm"


def medication_fact(description: str, item: dict, record: SyntheaRecord, recall: Recall) -> Fact:
    name, strength, form = drug(description)
    since = when(item["start"], record, recall, ongoing=True)
    lay_name = name.startswith(("a ", "an ", "the "))  # e.g. "the contraceptive pill": says what it is
    if lay_name:
        answer = f"{cap(name)}, {since}."
    elif recall == "high":
        if not re.search(r"[a-z]", name[:1]):  # brand name, e.g. Tylenol
            answer = f"{cap(name)}, {since}."
        else:
            what = f"{article(form)} called {name}" if form else f"a medicine called {name}"
            answer = f"{cap(what)}{f', {strength}' if strength else ''}, {since}."
    elif for_what := purpose(item["reason"]):
        what = article(form) if form else "some medicine"
        answer = f"{cap(what)} for my {for_what}, {since}."
    else:  # never invent a purpose
        answer = f"Another {form or 'medicine'} I take, don't ask me what it's for."
    truth = f"{description}, since {item['start'][:10]}" + (
        f" (for: {item['reason']})" if item["reason"] else ""
    )
    return Fact(
        id=f"med_{slug(name)}", topic=f"medication: {name}", truth=truth, lay_answer=answer, reveal="on_ask"
    )


def code_facts(
    record: SyntheaRecord, recall: Recall, personalities: tuple[PersonalityType | None, ...]
) -> tuple[list[Fact], list[str]]:
    """Medical facts the LLM must never write, plus social phrases for the creator. Logs what it leaves out."""
    history, social, dropped = classify(record)
    if dropped:
        log(f"dropped {len(dropped)} condition(s) not in terms.py: {'; '.join(dropped)}")
    facts: list[Fact] = []

    for lay, item in sorted(history.items(), key=lambda kv: (kv[1]["start"], kv[0])):
        ongoing = item["active"] and lay not in terms.EVENTS
        answer = f"{cap(lay)}, {when(item['start'], record, recall, ongoing=ongoing)}."
        truth = f"{' / '.join(item['descriptions'])}, since {item['start'][:10]}" + (
            "" if item["active"] else " (resolved)"
        )
        facts.append(
            Fact(
                id=f"pmh_{slug(lay)}",
                topic=f"past illness: {lay}",
                truth=truth,
                lay_answer=answer,
                reveal="on_ask",
            )
        )

    # Refills are separate rows: merge per drug, keep it if still taken, date it from the first prescription
    meds = {d: m for d, m in merge(record.prescriptions, lambda e: e.description).items() if m["active"]}
    for description in sorted(set(meds) & terms.NOT_ONGOING):
        log(f"left out hospital-only medication: {description}")
    for description, item in sorted(meds.items(), key=lambda kv: (kv[1]["start"], kv[0])):
        if description not in terms.NOT_ONGOING:
            facts.append(medication_fact(description, item, record, recall))

    allergies = merge(
        [e for e in record.allergies if not e.stop and e.description not in terms.SKIP_ALLERGIES],
        lambda e: e.description,
    )
    for description, item in sorted(allergies.items(), key=lambda kv: (kv[1]["start"], kv[0])):
        lay = terms.ALLERGIES.get(description)
        if not lay:
            lay = re.sub(r" \((substance|organism)\)$", "", description).lower()
            log(f"allergy wording parsed from the description: {description}")
        answer = f"I'm allergic to {lay}." + (
            f" I've known since {item['start'][:4]}." if recall == "high" else ""
        )
        facts.append(
            Fact(
                id=f"all_{slug(lay)}",
                topic=f"allergy: {lay}",
                truth=f"{description}, since {item['start'][:10]}",
                lay_answer=answer,
                reveal="on_ask",
            )
        )
    if not allergies:
        facts.append(
            Fact(
                id="all_none",
                topic="allergies",
                truth="No known allergies in the record",
                lay_answer="None that I know of.",
                reveal="on_ask",
            )
        )

    operations = merge(
        [e for e in record.procedures if e.description in terms.OPERATIONS],
        lambda e: terms.OPERATIONS[e.description],
    )
    for lay, item in sorted(operations.items(), key=lambda kv: (kv[1]["start"], kv[0])):
        answer = f"I had {lay} {when(item['start'], record, recall, ongoing=False)}."
        truth = f"{' / '.join(item['descriptions'])}, {item['start'][:10]}"
        facts.append(
            Fact(
                id=f"proc_{slug(lay)}",
                topic=f"operation: {lay}",
                truth=truth,
                lay_answer=answer,
                reveal="on_ask",
            )
        )

    if record.smoking_status in terms.SMOKING:
        downplay = record.smoking_status == terms.DAILY_SMOKER and DOWNPLAY_SMOKING & set(personalities)
        facts.append(
            Fact(
                id="soc_smoking",
                topic="smoking",
                truth=f"Smoking status: {record.smoking_status}",
                lay_answer=terms.SMOKING[record.smoking_status],
                downplayed_answer=terms.SMOKING_DOWNPLAYED if downplay else None,
                reveal="on_ask",
            )
        )
    elif record.smoking_status:
        log(f"left out unknown smoking status: {record.smoking_status}")

    return unique(facts), social


def unique(facts: list[Fact]) -> list[Fact]:
    # Deterministic ids: a second fact with the same id gets _2, _3, ...
    seen: dict[str, int] = {}
    out = []
    for f in facts:
        n = seen[f.id] = seen.get(f.id, 0) + 1
        out.append(f if n == 1 else f.model_copy(update={"id": f"{f.id}_{n}"}))
    return out
