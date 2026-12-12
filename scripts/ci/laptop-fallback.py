"""Moves a pull request's Mac check from the KROK laptop to GitHub's Macs when it fails there (owner, 12 Dec 2026:
everything that can run on the laptop runs there; a check that fails moves to GitHub, the others stay). Run by
.github/workflows/laptop-fallback.yml; see docs/MAC_RUNNER.md.

  laptop-fallback.py event   after an ios-ci, qa-ios or daily-check run of a pull request ends in failure (or was
                             stopped) on the laptop (RUN_ID, HEAD_SHA, HEAD_BRANCH, HEAD_REPO): that run is re-run in
                             full. A re-run goes to GitHub's Macs (scripts/ci/pick-mac.py). The change's other checks
                             stay where they are.
  laptop-fallback.py sweep   every 10 minutes: a check waiting over 15 minutes for the laptop while no laptop runner is
                             online is stopped and re-run on GitHub's Macs.

Only a pull request's newest commit, and only a run's first attempt, is moved: nothing is re-run twice. Uses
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

def move(run, why):
    """Re-runs this run in full; a re-run goes to GitHub's Macs (pick-mac.py). Stops it first if it is still going."""
    if api(f"actions/runs/{run['id']}")["status"] != "completed":
        api(f"actions/runs/{run['id']}/cancel", "POST")
        deadline = time.time() + 300
        while time.time() < deadline and api(f"actions/runs/{run['id']}")["status"] != "completed":
            time.sleep(10)
    api(f"actions/runs/{run['id']}/rerun", "POST")
    print(f"::notice::{run['name']} moved to GitHub's Macs: {why}")

def event():
    sha, branch = os.environ["HEAD_SHA"], os.environ["HEAD_BRANCH"]
    if os.environ.get("HEAD_REPO") != REPO:
        return print("Change from a fork: never on the laptop.")
    if not head_is(sha, branch):
        return print(f"{branch} has a newer commit than {sha[:7]}: its own checks decide.")
    run = api(f"actions/runs/{os.environ['RUN_ID']}")
    if run["run_attempt"] > 1:
        return print(f"{run['name']} was already re-run (attempt {run['run_attempt']}).")
    if not on_laptop(run["id"])[0]:
        return print(f"{run['name']} did not run on the laptop: nothing to move.")
    move(run, "it failed on the laptop")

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
    moved = 0
    for status in ("queued", "in_progress"):
        for run in api(f"actions/runs?status={status}&event=pull_request&per_page=100").get("workflow_runs", []):
            if run["name"] not in CHECKS or run["run_attempt"] > 1 or run["head_repository"]["full_name"] != REPO:
                continue
            for job in on_laptop(run["id"])[1]:
                waited = now - datetime.datetime.fromisoformat(job["created_at"].replace("Z", "+00:00"))
                if job["status"] == "queued" and LAPTOP_LABEL in job.get("labels", []) and waited.total_seconds() > 900:
                    if head_is(run["head_sha"], run["head_branch"]):
                        move(run, f"it waited {int(waited.total_seconds() // 60)} min for the laptop, which is offline")
                        moved += 1
                    break
    if not moved:
        print("The laptop is offline, but no check is waiting for it.")

{"event": event, "sweep": sweep}[sys.argv[1]]()
