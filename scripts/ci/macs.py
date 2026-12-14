"""Shared helpers for choosing and moving Mac checks between the KROK laptop and GitHub's Macs (docs/MAC_RUNNER.md).

Used by pick-mac.py, mac-watchdog.py, laptop-fallback.py and collector-gate.py.
"""
import json, os, urllib.request

LAPTOP_LABEL = "krok-mac"
GITHUB_LABEL = "xcode-27"
GITHUB = '"xcode-27"'
LAPTOP = '["self-hosted", "macOS", "krok-mac"]'
# A check moves at most this many times (laptop <-> GitHub) before it stays where it is: no endless back and forth.
MAX_ATTEMPT = 8


def api(path, method="GET", token=None):
    token = token or os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    request = urllib.request.Request(
        f"https://api.github.com/repos/{os.environ.get('REPO') or os.environ['GITHUB_REPOSITORY']}/{path}", method=method,
        headers={"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(request, timeout=30) as response:
        body = response.read()
    return json.loads(body) if body else {}


def laptops():
    """(online, free) laptop runners, from RUNNER_STATUS_TOKEN (read-only runner status). Raises if unreadable."""
    runners = api("actions/runners?per_page=100", token=os.environ["RUNNER_STATUS_TOKEN"]).get("runners", [])
    mine = [r for r in runners if LAPTOP_LABEL in {label["name"] for label in r.get("labels", [])}]
    online = [r for r in mine if r.get("status") == "online"]
    return online, [r for r in online if not r.get("busy")]


def mac_jobs(run_id, attempt):
    """The Mac jobs of one attempt of a run (not the Linux runner, watchdog or server jobs). A job skipped on purpose
    (ios-ci `release-collector` when the daily-data check runs its tests, collector-gate.py) is not one: it never needs
    a Mac, and it must not count as started or waiting."""
    jobs = api(f"actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100").get("jobs", [])
    return [j for j in jobs if {LAPTOP_LABEL, GITHUB_LABEL} & set(j.get("labels", [])) and j.get("conclusion") != "skipped"]


def never_started(jobs):
    """True when the attempt had Mac jobs and none of them ever got a Mac: they were stopped while waiting."""
    return bool(jobs) and all(not j.get("runner_name") for j in jobs)


def on_laptop(jobs):
    return any(LAPTOP_LABEL in j.get("labels", []) for j in jobs)


def ran_on_laptop_before(run_id, attempt):
    """True when an earlier attempt of this run really ran on the laptop (and so failed there): it stays on GitHub."""
    for n in range(1, attempt):
        jobs = mac_jobs(run_id, n)
        if on_laptop(jobs) and not never_started(jobs):
            return True
    return False
