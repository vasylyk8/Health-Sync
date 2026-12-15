#!/usr/bin/env python3
"""Status snapshot of the whole integrations build plan, for the owner (owner, 15 Dec 2026).

Run it through scripts/plan-status.sh at the start of every build session (Claude or Gemini) and show the owner its
output as is, so the snapshot looks the same whichever AI shows it.

Reads the build order and the Status column of docs/integrations/README.md §2 (Steps 1-4) and the open pull requests
(gh). A part whose open PR title starts with its short name ("Intervals.icu: ...", BUILD_PROMPT.md §0) is "being built".
Without gh it says "in-progress list unavailable" and shows the rest.

Status words (start of the Status cell, README §1 key):
  ✅ done      Done, Live (Step 1: also an approved application, or none needed)
  🔨 building  an open PR for the part (Steps 2-4), or Building
  ⏳ waiting   Owner to apply, Applied, Built (behind a flag the owner turns on), Approved-but-waiting wording (requested, sent, waitlist, redirected), Works as/via
  ⬜ not started  Not started, Not listed, Approved in Steps 2-4 (ready to build, nobody on it), anything else ours to do
  ❌ blocked   Blocked, Declined (reason: the text after it)

Parallel safety (owner, 15 Dec 2026), for not-started parts in Steps 2-4, from the "Needs first" and "Touches" columns:
  ▶️ can start now
  ⏸ waits for <part>: a "Needs first" part isn't done yet, or it shares a "Touches" area with a part being built
At most 3 parts are built at once ("N of 3 slots in use").

  scripts/plan-status.sh --part "<name>"   one-line check for the part a session is about to start.
  Exit code: 0 can start, 1 must wait (says for what), 2 can't see open pull requests (ask the owner), 3 unknown part.
"""
import json
import os
import re
import shutil
import signal
import subprocess
import sys

REPO = "vasylyk8/Health-Sync"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
README = os.path.join(ROOT, "docs", "integrations", "README.md")
WIDTH = 36  # characters per line: fits a phone screen
SLOTS = 3  # parts built at once (owner, 15 Dec 2026)


def plain(cell: str) -> str:
    cell = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", cell)  # links -> their text
    return re.sub(r"[`*]", "", cell).strip()


def short_name(name: str) -> str:
    return re.split(r" \(|:", name, maxsplit=1)[0].strip()


def parts():
    """Yields (step, short name, status, note, needs first, touches) for every row of §2 Steps 1-4."""
    step = None
    with open(README, encoding="utf-8") as f:
        for line in f:
            heading = re.match(r"### Step (\d)", line)
            if heading:
                step = int(heading.group(1))
                header = None
                continue
            if line.startswith("## ") and step:
                break
            if step is None or not line.startswith("|"):
                continue
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if header is None:
                header = [c.lower() for c in cells]
                continue
            if set(line.strip()) <= set("|- "):
                continue
            row = dict(zip(header, cells))
            name = plain(row.get("integration", ""))
            if name:
                yield (step, short_name(name), plain(row.get("status", "")), plain(row.get("note", "")),
                       items(row.get("needs first", "")), items(row.get("touches", "")))


def items(cell: str):
    return [x.strip() for x in plain(cell).split(",") if x.strip() and x.strip() not in ("—", "-")]


def matches(wanted: str, name: str) -> bool:
    return name.lower().startswith(wanted.lower())


def merged(row) -> bool:
    """Its code is on main: done, live, or built behind a flag that isn't on yet."""
    return row["kind"] == "done" or row["status"].lower().startswith("built")


def open_prs():
    """Open PR (number, title) pairs, or None when gh is missing or fails."""
    if not shutil.which("gh"):
        return None
    try:
        out = subprocess.run(["gh", "api", f"repos/{REPO}/pulls?state=open&per_page=100"],
                             check=True, capture_output=True, text=True, timeout=60).stdout
        return [(p["number"], p["title"]) for p in json.loads(out)]
    except (subprocess.SubprocessError, ValueError, KeyError, OSError):
        return None


def classify(step: int, status: str):
    s = status.lower()
    # Step 1 is the applications: an accepted application, or one not needed, is done.
    if s.startswith(("done", "live")) or (step == 1 and ("approved" in s or "no approval needed" in s)):
        return "done"
    if s.startswith(("blocked", "declined")):
        return "blocked"
    if s.startswith("building"):
        return "building"
    if s.startswith(("not started", "not listed")) or (step > 1 and s.startswith("approved")):
        return "todo"
    if s.startswith(("owner to apply", "applied", "works", "redirected", "oauth app created", "built")) or \
            re.search(r"sent|requested|waitlist|waiting", s):
        return "waiting"
    return "todo"


def reason(status: str, note: str) -> str:
    if status.lower().startswith("declined"):
        return status
    text = re.sub(r"^blocked\b[:\s]*", "", status, flags=re.I).strip(" ()")
    return text or note or "see its file"


def clip(text: str, width: int) -> str:
    return text if len(text) <= width else text[: width - 1].rstrip() + "…"


def build_rows(prs):
    rows = []
    for step, name, status, note, needs, touches in parts():
        kind = classify(step, status)
        pr = None
        if step > 1 and kind != "done":
            pr = next((n for n, t in prs or [] if t.lower().startswith(name.lower())), None)
            if pr:
                kind = "building"
        rows.append(dict(step=step, name=name, kind=kind, status=status, note=note,
                         needs=needs, touches=touches, pr=pr))
    builds = [r for r in rows if r["step"] > 1]
    for r in builds:
        if r["kind"] != "todo":
            continue
        unmet = [n for n in r["needs"] if not any(matches(n, o["name"]) and merged(o) for o in builds)]
        clash = [o["name"] for o in builds if o is not r and o["kind"] == "building"
                 and set(o["touches"]) & set(r["touches"])]
        r["waits"] = unmet + [c for c in clash if c not in unmet]
    return rows


def check_part(wanted: str) -> int:
    prs = open_prs()
    rows = [r for r in build_rows(prs) if r["step"] > 1]
    row = next((r for r in rows if r["name"].lower() == wanted.lower()), None) or \
        next((r for r in rows if matches(wanted, r["name"])), None)
    if row is None:
        print(f"No part called {wanted} in the plan.")
        return 3
    if prs is None:
        print(f"{row['name']}: can't see open pull requests, so I can't tell if it clashes. Ask the owner.")
        return 2
    building = sum(1 for r in rows if r["kind"] == "building")
    if row["kind"] == "building":
        print(f"⏸ {row['name']} is already being built" + (f" (PR {row['pr']})." if row["pr"] else "."))
        return 1
    if row["kind"] != "todo":
        print(f"⏸ {row['name']} isn't ready to build: {row['status']}")
        return 1
    if row["waits"]:
        print(f"⏸ {row['name']} waits for {', '.join(row['waits'])}.")
        return 1
    if building >= SLOTS:
        print(f"⏸ {row['name']} can't start: {building} of {SLOTS} slots in use.")
        return 1
    print(f"▶️ {row['name']} can start now ({building} of {SLOTS} slots in use).")
    return 0


def main() -> None:
    prs = open_prs()
    rows = build_rows(prs)
    symbol = {"done": "✅", "building": "🔨", "waiting": "⏳", "todo": "⬜", "blocked": "❌"}
    count = {k: sum(1 for r in rows if r["kind"] == k) for k in symbol}
    total = len(rows)
    building = sum(1 for r in rows if r["step"] > 1 and r["kind"] == "building")
    filled = round(10 * count["done"] / total) if total else 0
    print(f"{count['done']} of {total} done · {count['building']} being built · "
          f"{count['waiting']} waiting · {count['blocked']} blocked")
    print("▓" * filled + "░" * (10 - filled) + f" {round(100 * count['done'] / total) if total else 0}%")
    if prs is None:
        print("(in-progress list unavailable)")
    else:
        print(f"{building} of {SLOTS} slots in use")
    titles_by_step = {1: "Step 1 · Applications", 2: "Step 2 · Build now",
                      3: "Step 3 · Build when approved", 4: "Step 4 · Later"}
    for step in (1, 2, 3, 4):
        print()
        print(titles_by_step[step])
        for r in rows:
            if r["step"] != step:
                continue
            kind = r["kind"]
            line = f"{symbol[kind]} {r['name']}"
            if kind == "building" and r["pr"]:
                line += f" · PR {r['pr']}"
            elif kind == "blocked":
                line = f"{line}: {reason(r['status'], r['note'])}"
            elif kind == "todo" and step > 1:
                if r["waits"]:
                    line = clip(f"⏸ {r['name']}", WIDTH + 2) + "\n" + f"   waits for {', '.join(r['waits'])}"
                elif prs is not None and building < SLOTS:
                    line = f"▶️ {r['name']}"
            print("\n".join(clip(x, WIDTH + 2) for x in line.split("\n")))
    print()
    print("✅ done 🔨 being built ⏳ waiting on others ⬜ not started ❌ blocked")
    print("▶️ can start now ⏸ waits for another part")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(signal, "SIGPIPE"):
        signal.signal(signal.SIGPIPE, signal.SIG_DFL)  # piping into head ends quietly
    if len(sys.argv) == 3 and sys.argv[1] == "--part":
        sys.exit(check_part(sys.argv[2]))
    main()
