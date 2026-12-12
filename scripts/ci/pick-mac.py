"""Chooses where ios-ci's main test job and testflight's upload job run and prints it as a GitHub output (`mac=<JSON runs-on value>`).

The KROK laptop runner (label krok-mac, docs/MAC_RUNNER.md) is used only when all of these hold; otherwise GitHub's Macs:
- the repository variable KROK_MAC_RUNNER is "on" (the switch: set it to "off" to stop using the laptop at once);
- the change comes from this repository, never from a fork (the repository is public);
- PREFER_GITHUB is not "true" (set for ios-ci's check of main after a merge, which nothing waits on, so the laptop
  stays free for that merge's TestFlight build);
- RUNNER_STATUS_TOKEN (read-only "Administration" access to this repository) shows the laptop online and not busy,
  so a laptop that is off, asleep or busy never leaves a job waiting.
"""
import json, os, urllib.request

GITHUB = '"xcode-27"'
LAPTOP = '["self-hosted", "macOS", "krok-mac"]'

def choose():
    if os.environ.get("KROK_MAC_RUNNER", "").strip().lower() != "on":
        return GITHUB, "laptop runner switched off (KROK_MAC_RUNNER)"
    if os.environ.get("PREFER_GITHUB") == "true":
        return GITHUB, "laptop kept free for the TestFlight build"
    if os.environ.get("SAME_REPO") != "true":
        return GITHUB, "change from a fork"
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
    for runner in runners:
        labels = {label["name"] for label in runner.get("labels", [])}
        if "krok-mac" in labels and runner.get("status") == "online" and not runner.get("busy"):
            return LAPTOP, f"laptop {runner.get('name')} is online and free"
    return GITHUB, "laptop offline or busy"

mac, why = choose()
print(f"Mac for this run: {mac} ({why})")
with open(os.environ["GITHUB_OUTPUT"], "a") as out:
    out.write(f"mac={mac}\n")
