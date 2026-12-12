"""Moves a change's Mac checks from the KROK laptop to GitHub's Macs when the laptop fails (owner, 12 Dec 2026: all on
the laptop, or all on GitHub, never a mix). Run by .github/workflows/laptop-fallback.yml; see docs/MAC_RUNNER.md.

  laptop-fallback.py event   after an ios-ci, qa-ios or daily-check run of a pull request finishes (HEAD_SHA,
                             HEAD_BRANCH, HEAD_REPO): if any of that commit's checks failed or was stopped on the laptop,
                             every one of its checks that ran on the laptop is re-run in full, those still running there
                             stopped first. A re-run goes to GitHub's Macs (scripts/ci/pick-mac.py).
  laptop-fallback.py sweep   every few minutes: a check waiting for the laptop for over 15 minutes while no laptop runner
                             is online is stopped, which starts the above.

Only a pull request's newest commit is touched, and only a run's first attempt: nothing is re-run twice. Uses
GITHUB_TOKEN (actions: write) and, for the sweep, RUNNER_STATUS_TOKEN (read-only runner status).
"""
import datetime, json, os, sys, time, urllib.request

REPO = os.environ["REPO"]
CHECKS = {"ios-ci", "qa-ios", "daily-check"}
LAPTOP_LABEL = "krok-mac"

def api(path, method="GET", token=None):
    request = urllib.request.Request(
        f"https://api.github.com/repos/{REPO}/{path}", method=method,
        headers={"Authorization": "Bearer " + (token or os.environ["GH_TOKEN"]), "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(request, timeout=30) as response:
        body = response.read()
    return json.loads(body) if body else {}

def on_laptop(run_id, attempt=1):
    jobs = api(f"actions/runs/{run_id}/attempts/{attempt}/jobs?per_page=100").get("jobs", [])
    return any(LAPTOP_LABEL in job.get("labels", []) for job in jobs), jobs

def head_is(sha, branch):
    try:
        return api(f"branches/{branch}")["commit"]["sha"] == sha
    except Exception:
        return False

def laptop_runs(sha):
    """This commit's pull-request checks whose first attempt ran on the laptop, with how that attempt ended."""
    found = []
    for run in api(f"actions/runs?head_sha={sha}&event=pull_request&per_page=100").get("workflow_runs", []):
        if run["name"] in CHECKS and on_laptop(run["id"])[0]:
            found.append((run, api(f"actions/runs/{run['id']}/attempts/1")))
    return found

def fall_back(sha, why):
    """Every laptop check of this commit is re-run in full; a re-run goes to GitHub's Macs (pick-mac.py)."""
    print(f"{why}: all of {sha[:7]}'s checks move to GitHub's Macs.")
    runs = [run for run, _ in laptop_runs(sha) if run["run_attempt"] == 1]
    for run in runs:
        if run["status"] != "completed":
            api(f"actions/runs/{run['id']}/cancel", "POST")
            print(f"  {run['name']}: still on the laptop, stopped")
    deadline = time.time() + 300
    while time.time() < deadline and any(api(f"actions/runs/{r['id']}")["status"] != "completed" for r in runs):
        time.sleep(10)
    for run in runs:
        try:
            api(f"actions/runs/{run['id']}/rerun", "POST")
            print(f"::notice::{run['name']} moved to GitHub's Macs after a laptop failure")
        except Exception as error:
            print(f"::warning::{run['name']} could not be re-run ({error}); re-run it by hand")

def event():
    sha, branch = os.environ["HEAD_SHA"], os.environ["HEAD_BRANCH"]
    if os.environ.get("HEAD_REPO") != REPO:
        return print("Change from a fork: never on the laptop.")
    if not head_is(sha, branch):
        return print(f"{branch} has a newer commit than {sha[:7]}: its own checks decide.")
    fallen = [f"{run['name']} ({first.get('conclusion')})" for run, first in laptop_runs(sha)
              if first.get("status") == "completed" and first.get("conclusion") in ("failure", "cancelled", "timed_out")]
    if not fallen:
        return print(f"No check of {sha[:7]} failed on the laptop: nothing to move.")
    fall_back(sha, "Failed on the laptop: " + ", ".join(fallen))

def sweep():
    if not os.environ.get("RUNNER_STATUS_TOKEN"):
        return print("No RUNNER_STATUS_TOKEN: cannot tell whether the laptop is online.")
    try:
        runners = api("actions/runners?per_page=100", token=os.environ["RUNNER_STATUS_TOKEN"]).get("runners", [])
    except Exception as error:  # a scheduled run every 10 minutes: never fail it over a status read
        return print(f"::warning::Could not read the laptop's status ({type(error).__name__})")
    if any(r.get("status") == "online" and LAPTOP_LABEL in {l["name"] for l in r.get("labels", [])} for r in runners):
        return print("A laptop runner is online: checks waiting for it will start there.")
    now = datetime.datetime.now(datetime.timezone.utc)
    stuck = {}
    for status in ("queued", "in_progress"):
        for run in api(f"actions/runs?status={status}&event=pull_request&per_page=100").get("workflow_runs", []):
            if run["name"] not in CHECKS or run["run_attempt"] > 1 or run["head_repository"]["full_name"] != REPO:
                continue
            for job in on_laptop(run["id"])[1]:
                waited = now - datetime.datetime.fromisoformat(job["created_at"].replace("Z", "+00:00"))
                if job["status"] == "queued" and LAPTOP_LABEL in job.get("labels", []) and waited.total_seconds() > 900:
                    stuck[run["head_sha"]] = (run["head_branch"], int(waited.total_seconds() // 60))
    if not stuck:
        return print("The laptop is offline, but no check is waiting for it.")
    for sha, (branch, minutes) in stuck.items():
        if head_is(sha, branch):
            fall_back(sha, f"Waited {minutes} min for the laptop, which is offline")

{"event": event, "sweep": sweep}[sys.argv[1]]()
