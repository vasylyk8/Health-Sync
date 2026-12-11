"""Waits on Linux until Apple has processed a TestFlight build, then makes sure the internal testers can install it.

The Mac uploads the build and stops (ios/fastlane/Fastfile, lane beta); Apple's processing took 2 minutes typically and
70 minutes on 11 Dec 2026, and held a Mac the whole time. This job runs after the upload in the same testflight run, so
the workflow's concurrency group still keeps the next build from picking a build number before this one is known.

Reads ASC_KEY_ID/ASC_ISSUER_ID/ASC_KEY_P8, BUNDLE_ID and BUILD (the build number the Mac uploaded). Changes only one
thing: if the internal tester group does not get every build automatically, it adds this build to that group.
"""
import json, os, subprocess, sys, time, urllib.error, urllib.parse, urllib.request
from pathlib import Path

API = "https://api.appstoreconnect.apple.com/v1/"
LIMIT = 100 * 60  # seconds; the job's own timeout is a little longer
DONE = {"VALID"}
BROKEN = {"FAILED", "INVALID"}


def token():
    # A fresh token per call: each lasts 15 minutes and processing can take longer.
    return subprocess.check_output([sys.executable, str(Path(__file__).with_name("asc_jwt.py"))], text=True).strip()


def call(method, path, body=None):
    request = urllib.request.Request(API + path, method=method, data=json.dumps(body).encode() if body else None,
                                     headers={"Authorization": "Bearer " + token(), "Content-Type": "application/json"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                raw = response.read()
                return response.status, json.loads(raw) if raw else {}
        except urllib.error.HTTPError as error:
            if error.code < 500 or attempt == 2:
                return error.code, json.loads(error.read() or b"{}")
        except (urllib.error.URLError, TimeoutError):
            if attempt == 2:
                raise
        time.sleep(20)


def stamp(start):
    return f"{(time.time() - start) / 60:.1f} min"


def main():
    build_number = os.environ.get("BUILD", "").strip()
    if not build_number:
        sys.exit("::error::No build number from the upload job")
    start = time.time()
    _, apps = call("GET", "apps?" + urllib.parse.urlencode({"filter[bundleId]": os.environ["BUNDLE_ID"]}))
    app_id = apps["data"][0]["id"]

    # Newest first: a build number could repeat under another app version.
    query = urllib.parse.urlencode({"filter[app]": app_id, "filter[version]": build_number, "sort": "-uploadedDate", "limit": 5})
    build, state, last = None, None, None
    while time.time() - start < LIMIT:
        code, doc = call("GET", "builds?" + query)
        builds = doc.get("data", []) if code < 300 else []
        if builds:
            build = builds[0]
            state = build["attributes"].get("processingState")
            if state != last:
                print(f"build {build_number}: {state} after {stamp(start)}")
                last = state
            if state in DONE or state in BROKEN:
                break
        elif last is None:
            print(f"build {build_number}: not visible in App Store Connect yet ({stamp(start)})")
            last = "missing"
        time.sleep(30)

    if state in BROKEN:
        sys.exit(f"::error::Apple could not process build {build_number} ({state})")
    if state not in DONE:
        sys.exit(f"::error::Build {build_number} was still {state or 'not visible'} after {stamp(start)}")

    # Internal testers: the group testers.py uses gets every build when hasAccessToAllBuilds is on; otherwise add it.
    _, groups = call("GET", f"apps/{app_id}/betaGroups?limit=50")
    group = next((g for g in groups.get("data", []) if g["attributes"].get("isInternalGroup")), None)
    if group is None:
        print("::warning::No internal TestFlight group; testers.py creates one on the next upload")
    elif group["attributes"].get("hasAccessToAllBuilds"):
        print(f"internal group '{group['attributes']['name']}' gets every build")
    else:
        code, doc = call("POST", f"betaGroups/{group['id']}/relationships/builds",
                         {"data": [{"type": "builds", "id": build["id"]}]})
        if code >= 300:
            sys.exit(f"::error::Could not add build {build_number} to '{group['attributes']['name']}' ({code}): "
                     + "; ".join(f"{e.get('code')}: {e.get('detail')}" for e in doc.get("errors", [])))
        print(f"added build {build_number} to internal group '{group['attributes']['name']}'")
    print(f"::notice::TestFlight build {build_number} is ready for testers ({stamp(start)} after the upload)")


main()
