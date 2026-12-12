"""Keeps a pull request's Mac check from waiting for a Mac (owner, 12 Dec 2026: waiting for a Mac was the biggest hold-up).

Runs next to the Mac jobs of one attempt of an ios-ci or daily-check run, on GitHub's free Linux machines, and checks
every minute until one of its Mac jobs has started:
- on the laptop: none started after WAIT_MINUTES (5) -> stop the run, to move it to GitHub's Macs;
- on GitHub's Macs: none started yet and a laptop runner is free -> stop the run, to move it to the laptop (not after
  a failure on the laptop: from then on the check stays on GitHub).
laptop-fallback.yml then re-runs the stopped run, and pick-mac.py sends the re-run to the other side. A check moves only
while none of its Mac jobs has started (nothing that ran is thrown away), and at most until attempt MAX_ATTEMPT.

Env: GH_TOKEN (actions: write), RUNNER_STATUS_TOKEN (read-only runner status), REPO, RUN_ID, RUN_ATTEMPT, MAC (the
runs-on value pick-mac.py chose), WAIT_MINUTES (optional).
"""
import os, time

from macs import LAPTOP_LABEL, MAX_ATTEMPT, api, laptops, mac_jobs, ran_on_laptop_before


def main():
    run_id, attempt = os.environ["RUN_ID"], int(os.environ["RUN_ATTEMPT"])
    laptop = LAPTOP_LABEL in os.environ["MAC"]
    side = "the laptop" if laptop else "GitHub's Macs"
    if attempt >= MAX_ATTEMPT:
        return print(f"Attempt {attempt}: moved enough times; it stays on {side}.")
    if not laptop:
        try:
            failed_there = ran_on_laptop_before(run_id, attempt)
        except Exception as error:
            return print(f"Could not read the earlier attempts ({type(error).__name__}): it stays on GitHub's Macs.")
        if failed_there:
            return print("It failed on the laptop earlier: it stays on GitHub's Macs.")
    wait = float(os.environ.get("WAIT_MINUTES") or 5) * 60
    start = time.time()
    while True:
        try:
            jobs = mac_jobs(run_id, attempt)
        except Exception as error:  # a read hiccup: try again next minute
            print(f"Could not read the jobs ({type(error).__name__})")
            jobs = None
        if jobs is not None:
            started = [j for j in jobs if j.get("runner_name") or j["status"] != "queued"]
            if started:
                return print(f"{started[0]['name']} started on {started[0].get('runner_name') or side}: nothing to move.")
            waited = int((time.time() - start) // 60)
            if jobs and laptop and time.time() - start >= wait:
                return stop(run_id, f"nothing started on the laptop after {waited} min: moving to GitHub's Macs")
            if jobs and not laptop and os.environ.get("RUNNER_STATUS_TOKEN"):
                try:
                    free = laptops()[1]
                except Exception as error:
                    print(f"Could not read the laptop's status ({type(error).__name__})")
                    free = []
                if free:
                    return stop(run_id, f"still waiting for a GitHub Mac and {free[0].get('name')} is free: moving to the laptop")
            print(f"Waiting for a Mac on {side} ({waited} min)")
        time.sleep(60)


def stop(run_id, why):
    print(f"::notice::{why}")
    api(f"actions/runs/{run_id}/cancel", "POST")
    time.sleep(600)  # this job is stopped with the run


if __name__ == "__main__":
    main()
