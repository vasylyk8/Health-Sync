#!/usr/bin/env python3
"""Save the owner-review screenshots from an ios-ci run as image files.

ios-ci prints every "review-*" screenshot into the log of its `test` job (see ScreenshotUITests.swift). This reads that
log through the GitHub API (works from the cloud sandbox, where the artifact storage host is not reachable) and writes
the images to a folder, so an agent can show them to the owner before merging a screen change (AGENTS.md).

Usage:
  python3 scripts/ci/review-shots.py <branch | run id> [output folder]   # default folder: review-shots
Picks the latest completed ios-ci run for the branch. Needs `gh` signed in.
"""
import base64
import json
import os
import subprocess
import sys

REPO = "vasylyk8/Health-Sync"


def api(path, raw=False):
    out = subprocess.run(["gh", "api", path], check=True, capture_output=True).stdout
    return out if raw else json.loads(out)


def find_run(target):
    if target.isdigit():
        return api(f"repos/{REPO}/actions/runs/{target}")
    runs = api(f"repos/{REPO}/actions/workflows/ios-ci.yml/runs?branch={target}&status=completed&per_page=1")
    if not runs["workflow_runs"]:
        sys.exit(f"No completed ios-ci run for branch {target}.")
    return runs["workflow_runs"][0]


def extract(log, folder):
    """Decodes the REVIEW-BEGIN <name> / <base64> / REVIEW-END blocks. Each log line starts with a timestamp.
    A test retried after a flaky failure prints its screenshots again; the last copy of each name wins."""
    os.makedirs(folder, exist_ok=True)
    saved, name, data = {}, None, []
    for line in log.splitlines():
        text = line.split(" ", 1)[1] if " " in line else line
        if text.startswith("REVIEW-BEGIN "):
            name, data = os.path.basename(text.split(" ", 1)[1].strip()), []
        elif text.startswith("REVIEW-END") and name:
            path = os.path.join(folder, name)
            with open(path, "wb") as f:
                f.write(base64.b64decode("".join(data)))
            saved[name] = path
            name = None
        elif name:
            data.append(text.strip())
    return sorted(saved.values())


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    folder = sys.argv[2] if len(sys.argv) > 2 else "review-shots"
    run = find_run(sys.argv[1])
    jobs = api(f"repos/{REPO}/actions/runs/{run['id']}/jobs?per_page=100")["jobs"]
    test = next((j for j in jobs if j["name"] == "test"), None)
    if not test:
        sys.exit(f"Run {run['id']} has no test job.")
    saved = extract(api(f"repos/{REPO}/actions/jobs/{test['id']}/logs", raw=True).decode("utf-8", "replace"), folder)
    print(f"Run {run['id']} ({run['head_branch']}, {run.get('conclusion')}): {run['html_url']}")
    print(f"{len(saved)} screenshot(s) in {folder}/" if saved else "No review screenshots in this run's log.")
    for p in saved:
        print("  " + p)


if __name__ == "__main__":
    main()
