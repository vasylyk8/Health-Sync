"""Decides where a pull request's shipping-build check runs (owner, 14 Dec 2026: fewer Macs per change, so a change's
checks fit the laptop's two runners and nothing waits 5 minutes for a Mac).

The shipping-build check (ios-ci `release-collector`: the sync tests built as the phone ships them, without diagnostic
flags) and the daily-data check (daily-check `check`) are both Release builds of about the same size. When a change
runs both and the daily-data check got a laptop runner, that job runs the shipping-build tests after its own check (one
laptop runner instead of two, about 17 min in all). Anywhere else (the daily-data check on GitHub's Macs, or no
daily-data check for this change) ios-ci runs them in their own job, side by side, as before: a GitHub Mac builds from
nothing, so doing both one after the other there would take about 50 minutes.

The rule both sides follow: the shipping-build tests run inside the daily-data check when that check first got a Mac on
the laptop (and in any later attempt of it, see daily-check.yml); otherwise in ios-ci. This job waits until the
daily-data check has a Mac (at most GIVE_UP_SECONDS), then prints where=daily-check or where=ios-ci. When unsure (no run
found, an API error, a timeout) it answers ios-ci: running the tests twice is safe, not running them is not.

Env: GH_TOKEN (actions: read), REPO, RUN_ID (this ios-ci run), HEAD_SHA (the pull request's head commit).
"""
import datetime, os, time

from macs import LAPTOP_LABEL, MAX_ATTEMPT, api, mac_jobs

FIND_SECONDS = 150     # the daily-data check is started by the same push; give GitHub this long to list it
QUIET_SECONDS = 240    # a daily-data run that ended without a Mac and was not re-run within this long stays that way
GIVE_UP_SECONDS = 25 * 60


def stamp(text):
    return datetime.datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()


def daily_run(sha, since):
    """The newest daily-check run for this commit started by the same push (or later), else None."""
    runs = api(f"actions/workflows/daily-check.yml/runs?head_sha={sha}&event=pull_request&per_page=30").get("workflow_runs", [])
    runs = [r for r in runs if stamp(r["created_at"]) >= since - 120]
    return max(runs, key=lambda r: stamp(r["created_at"]), default=None)


def first_mac(run):
    """True/False (laptop or not) for the first attempt whose check got a Mac; None while none has."""
    for attempt in range(1, run["run_attempt"] + 1):
        started = [j for j in mac_jobs(run["id"], attempt) if j.get("runner_name")]
        if started:
            return LAPTOP_LABEL in started[0].get("labels", [])
    return None


def decide():
    sha = os.environ["HEAD_SHA"]
    since = stamp(api(f"actions/runs/{os.environ['RUN_ID']}")["created_at"])
    start = time.time()
    while time.time() - start < GIVE_UP_SECONDS:
        try:
            run = daily_run(sha, since)
            if run is None:
                if time.time() - start > FIND_SECONDS:
                    return "ios-ci", "this change has no daily-data check"
            else:
                laptop = first_mac(run)
                if laptop is not None:
                    return ("daily-check", "the daily-data check got a laptop runner: it runs them after its own check") \
                        if laptop else ("ios-ci", "the daily-data check runs on GitHub's Macs: they run here, side by side")
                if run["status"] == "completed" and (
                        run["run_attempt"] >= MAX_ATTEMPT or time.time() - stamp(run["updated_at"]) > QUIET_SECONDS):
                    return "ios-ci", "the daily-data check ended without getting a Mac"
                print(f"Waiting for the daily-data check to get a Mac (attempt {run['run_attempt']}, {run['status']})")
        except Exception as error:  # a read hiccup: try again
            print(f"Could not read the daily-data check ({type(error).__name__})")
        time.sleep(30)
    return "ios-ci", "the daily-data check did not get a Mac in time"


def main():
    try:
        where, why = decide()
    except Exception as error:
        where, why = "ios-ci", f"could not tell ({type(error).__name__})"
    print(f"::notice::Shipping-build tests run in {where}: {why}")
    with open(os.environ.get("GITHUB_OUTPUT", os.devnull), "a") as out:
        out.write(f"where={where}\n")


if __name__ == "__main__":
    main()
