"""Sets the `ready-to-merge` commit status on a pull request's head commit: the one check `main` requires, so GitHub's
auto-merge ships a PR the moment everything that ran on it is green, with no session watching (owner, 16 Dec 2026).

Green means: every workflow run of the pull request on that commit (the latest run per workflow, event pull_request)
and every check from another app (Xcode Cloud) finished as success, skipped or neutral. Which workflows run depends on
the files changed, so the gate waits for whatever ran instead of naming them. Pending while any is still running,
failure if any failed. Drafts stay pending. Called by .github/workflows/merge-gate.yml on pull-request events (after a
short wait, so the checks a push or "ready" starts exist first) and whenever one of those workflows finishes.

Needs GITHUB_TOKEN (statuses: write, actions: read, checks: read, pull-requests: read), GITHUB_REPOSITORY, and SHA.
"""
import datetime as dt
import json
import os
import sys
import urllib.request

CONTEXT = "ready-to-merge"
SELF = "merge-gate"
OK = {"success", "skipped", "neutral"}
# Checks of a commit created within this long after it was pushed or its PR marked ready may not all exist yet.
SETTLE = dt.timedelta(minutes=3)


def api(path, method="GET", body=None):
    request = urllib.request.Request(
        f"https://api.github.com/repos/{os.environ['GITHUB_REPOSITORY']}/{path}", method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": "Bearer " + os.environ["GITHUB_TOKEN"], "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(request, timeout=30) as response:
        raw = response.read()
    return json.loads(raw) if raw else {}


def when(text):
    return dt.datetime.fromisoformat(text.replace("Z", "+00:00"))


def verdict(sha, pr, now):
    """(state, description) for the head commit of one open PR."""
    if pr["draft"]:
        return "pending", "Draft: checks run once it is marked ready"
    runs = api(f"actions/runs?head_sha={sha}&event=pull_request&per_page=100")["workflow_runs"]
    latest = {}
    for run in runs:
        if run["name"] != SELF and (run["workflow_id"] not in latest or run["id"] > latest[run["workflow_id"]]["id"]):
            latest[run["workflow_id"]] = run
    checks = [(r["name"], r["status"], r["conclusion"]) for r in latest.values()]
    for check in api(f"commits/{sha}/check-runs?per_page=100")["check_runs"]:
        if (check.get("app") or {}).get("slug") != "github-actions":
            checks.append((check["name"], check["status"], check["conclusion"]))
    failed = sorted(name for name, status, conclusion in checks if status == "completed" and conclusion not in OK)
    running = sorted(name for name, status, _ in checks if status != "completed")
    if failed:
        return "failure", "Failed: " + ", ".join(failed)
    if running:
        return "pending", "Waiting for: " + ", ".join(running)
    # "Ready" and a push start their checks within seconds; right after either, the latest runs may still be the
    # draft's (Mac jobs skipped) or none at all, which would read as green.
    started = [when(pr["created_at"])] + [when(r["created_at"]) for r in latest.values()]
    for event in api(f"issues/{pr['number']}/events?per_page=100"):
        if event.get("event") == "ready_for_review":
            started.append(when(event["created_at"]))
    if now - max(started) < SETTLE:
        return "pending", "Waiting for checks to start"
    return "success", f"All {len(checks)} checks green" if checks else "No checks needed"


def main():
    sha = os.environ["SHA"]
    now = dt.datetime.now(dt.timezone.utc)
    prs = [p for p in api(f"commits/{sha}/pulls") if p["state"] == "open" and p["head"]["sha"] == sha]
    if not prs:
        print(f"{sha[:7]}: no open pull request has it as its head commit; nothing to do")
        return
    state, description = verdict(sha, prs[0], now)
    print(f"PR #{prs[0]['number']} {sha[:7]}: {state} ({description})")
    api(f"statuses/{sha}", "POST", {"state": state, "context": CONTEXT, "description": description[:140]})


if __name__ == "__main__":
    sys.exit(main())
