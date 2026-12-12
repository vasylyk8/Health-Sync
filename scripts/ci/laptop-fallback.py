"""Re-runs a pull request's Mac check on the other kind of Mac, after an ios-ci or daily-check run ends (owner,
12 Dec 2026: everything that can run on the laptop runs there; a check that fails there, or waits too long for a Mac,
moves; the change's other checks stay). Run by .github/workflows/laptop-fallback.yml; see docs/MAC_RUNNER.md.

Two cases (RUN_ID, HEAD_SHA, HEAD_BRANCH, HEAD_REPO):
- the run was stopped while none of its Mac jobs had a Mac yet (mac-watchdog.py moving it, or GitHub giving up on
  finding a Mac): it is re-run, and pick-mac.py sends the re-run to the other side. At most until attempt MAX_ATTEMPT.
- it failed, timed out or was stopped on the laptop after its Mac jobs started, and no earlier attempt had run: it is
  re-run once, on GitHub's Macs.
Only a pull request's newest commit is re-run. Uses GITHUB_TOKEN (actions: write).
"""
import os

from macs import MAX_ATTEMPT, api, mac_jobs, never_started, on_laptop


def head_is(sha, branch):
    try:
        return api(f"branches/{branch}")["commit"]["sha"] == sha
    except Exception:
        return False


def main():
    sha, branch = os.environ["HEAD_SHA"], os.environ["HEAD_BRANCH"]
    if os.environ.get("HEAD_REPO") != os.environ["REPO"]:
        return print("Change from a fork: never on the laptop.")
    if not head_is(sha, branch):
        return print(f"{branch} has a newer commit than {sha[:7]}: its own checks decide.")
    run = api(f"actions/runs/{os.environ['RUN_ID']}")
    attempt = run["run_attempt"]
    jobs = mac_jobs(run["id"], attempt)
    # Stopped, or failed ("The job was not acquired by Runner"), before any Mac job got a Mac.
    if run["conclusion"] in ("cancelled", "failure") and never_started(jobs):
        if attempt >= MAX_ATTEMPT:
            return print(f"::warning::{run['name']} was moved {attempt - 1} times already; not moved again.")
        api(f"actions/runs/{run['id']}/rerun", "POST")
        to = "GitHub's Macs" if on_laptop(jobs) else "the laptop if a runner is free, else GitHub's Macs"
        return print(f"::notice::{run['name']} had not started after waiting for a Mac: re-run on {to}")
    if not on_laptop(jobs):
        return print(f"{run['name']} did not run on the laptop: nothing to move.")
    if any(not never_started(mac_jobs(run["id"], n)) for n in range(1, attempt)):
        return print(f"{run['name']} already ran once before this attempt: not re-run again.")
    api(f"actions/runs/{run['id']}/rerun", "POST")
    print(f"::notice::{run['name']} moved to GitHub's Macs: it failed on the laptop")


if __name__ == "__main__":
    main()
