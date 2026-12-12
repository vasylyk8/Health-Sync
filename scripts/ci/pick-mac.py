"""Chooses the Mac for a workflow's Mac jobs and prints it as a GitHub output (`mac=<JSON runs-on value>`).

All Mac jobs of one change go to the same place (owner, 12 Dec 2026: everything on the laptop, everything on GitHub if
the laptop fails, never a mix). The KROK laptop runners (label krok-mac, docs/MAC_RUNNER.md) are used when all hold:
- the repository variable KROK_MAC_RUNNER is "on" (the switch: set it to "off" to stop using the laptop at once);
- the change comes from this repository, never from a fork (the repository is public);
- PREFER_GITHUB is not "true" (set for runs nobody waits on: checks of main after a merge, nightly and manual runs);
- this is the run's first attempt: a re-run, including laptop-fallback.yml's after a laptop failure, goes to GitHub;
- RUNNER_STATUS_TOKEN (read-only "Administration" access to this repository) shows a laptop runner online, and with
  MAC_RULE=free one that is also not busy (TestFlight: a release goes to GitHub rather than wait behind checks).
  With MAC_RULE=online (checks) a busy laptop is still used: the job waits there for a free laptop runner.
"""
import json, os, urllib.request

GITHUB = '"xcode-27"'
LAPTOP = '["self-hosted", "macOS", "krok-mac"]'

def choose():
    if os.environ.get("KROK_MAC_RUNNER", "").strip().lower() != "on":
        return GITHUB, "laptop runner switched off (KROK_MAC_RUNNER)"
    if os.environ.get("PREFER_GITHUB") == "true":
        return GITHUB, "a run nobody waits on stays on GitHub"
    if os.environ.get("SAME_REPO") != "true":
        return GITHUB, "change from a fork"
    if int(os.environ.get("GITHUB_RUN_ATTEMPT", "1")) > 1:
        return GITHUB, "re-run: GitHub's Macs (fallback after a laptop failure, or a manual re-run)"
    token = os.environ.get("RUNNER_STATUS_TOKEN")
    if not token:
        return GITHUB, "no RUNNER_STATUS_TOKEN to check the laptop"
    request = urllib.request.Request(
        f"https://api.github.com/repos/{os.environ['GITHUB_REPOSITORY']}/actions/runners?per_page=100",
        headers={"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json"})
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            runners = json.load(response).get("runners", [])
    except Exception as error:  # never block CI on this check
        return GITHUB, f"could not read runner status ({type(error).__name__})"
    laptops = [r for r in runners if "krok-mac" in {label["name"] for label in r.get("labels", [])}]
    online = [r for r in laptops if r.get("status") == "online"]
    free = [r for r in online if not r.get("busy")]
    if os.environ.get("MAC_RULE", "free") == "online":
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
