"""Chooses the Mac for a workflow's Mac jobs and prints it as a GitHub output (`mac=<JSON runs-on value>`).

Everything that can run on the laptop runs there (owner, 12 Dec 2026). The KROK laptop runners (label krok-mac,
docs/MAC_RUNNER.md) are used when all hold:
- the repository variable KROK_MAC_RUNNER is "on" (the switch: set it to "off" to stop using the laptop at once);
- the change comes from this repository, never from a fork (the repository is public);
- PREFER_GITHUB is not "true" (set for runs nobody waits on: checks of main after a merge, nightly and manual runs);
- RUNNER_STATUS_TOKEN (read-only "Administration" access to this repository) shows a laptop runner online, and with
  MAC_RULE=free one that is also not busy (TestFlight: a release goes to GitHub rather than wait behind checks).
  With MAC_RULE=online (checks) a busy laptop is still used: the job waits there, and mac-watchdog.py moves it to
  GitHub if it has not started after 5 minutes.
A re-run (attempt 2 or later) depends on why the last attempt ended (needs GH_TOKEN with actions: read):
- it was stopped while still waiting for a Mac (mac-watchdog.py, or GitHub giving up on finding one): to the other
  side, that is, GitHub after the laptop, and the laptop after GitHub when a laptop runner is free (else GitHub), unless
  an earlier attempt failed on the laptop;
- anything else (a failure on the laptop moved by laptop-fallback.yml, or a manual re-run): GitHub's Macs.
"""
import os

from macs import GITHUB, LAPTOP, laptops, mac_jobs, never_started, on_laptop, ran_on_laptop_before

def choose():
    if os.environ.get("KROK_MAC_RUNNER", "").strip().lower() != "on":
        return GITHUB, "laptop runner switched off (KROK_MAC_RUNNER)"
    if os.environ.get("PREFER_GITHUB") == "true":
        return GITHUB, "a run nobody waits on stays on GitHub"
    if os.environ.get("SAME_REPO") != "true":
        return GITHUB, "change from a fork"
    rule = os.environ.get("MAC_RULE", "free")
    attempt = int(os.environ.get("GITHUB_RUN_ATTEMPT", "1"))
    if attempt > 1:
        if not os.environ.get("GH_TOKEN"):
            return GITHUB, "re-run: GitHub's Macs"
        try:
            last = mac_jobs(os.environ["GITHUB_RUN_ID"], attempt - 1)
            failed_on_laptop = ran_on_laptop_before(os.environ["GITHUB_RUN_ID"], attempt)
        except Exception as error:  # never block CI on this check
            return GITHUB, f"re-run; could not read the earlier attempts ({type(error).__name__})"
        if not never_started(last):
            return GITHUB, "re-run: GitHub's Macs (after a failure on the laptop, or a manual re-run)"
        if on_laptop(last):
            return GITHUB, "moved: it waited for the laptop"
        if failed_on_laptop:
            return GITHUB, "it failed on the laptop earlier: GitHub's Macs from then on"
        rule = "free"  # moved back from GitHub: only to a laptop runner that is free now
    if not os.environ.get("RUNNER_STATUS_TOKEN"):
        return GITHUB, "no RUNNER_STATUS_TOKEN to check the laptop"
    try:
        online, free = laptops()
    except Exception as error:  # never block CI on this check
        return GITHUB, f"could not read runner status ({type(error).__name__})"
    if rule == "online":
        if online:
            return LAPTOP, f"{len(online)} laptop runner(s) online, {len(free)} free"
        return GITHUB, "laptop offline"
    if free:
        return LAPTOP, f"laptop {free[0].get('name')} is online and free"
    return GITHUB, "laptop offline or busy"

if __name__ == "__main__":
    mac, why = choose()
    print(f"Mac for this run: {mac} ({why})")
    with open(os.environ["GITHUB_OUTPUT"], "a") as out:
        out.write(f"mac={mac}\n")
