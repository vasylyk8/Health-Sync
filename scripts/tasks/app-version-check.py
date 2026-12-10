"""Fails in seconds if the app version in ios/project.yml can no longer take TestFlight builds.

Apple closes a version for new builds once it is approved for the App Store. Uploading such a build fails only after a
full 10-15 minute Mac build (1, 8 and 10 Dec 2026), so this runs on Linux on every iOS pull request and before the
TestFlight build. Read-only: it lists App Store versions and changes nothing. Needs ASC_KEY_ID/ASC_ISSUER_ID/ASC_KEY_P8
and BUNDLE_ID. Apple being unreachable is a warning, not a failure: it says nothing about the change.
"""
import json, os, re, subprocess, sys, urllib.error, urllib.parse, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
# States after which Apple refuses new builds for that version number.
CLOSED = {
    "ACCEPTED", "PENDING_APPLE_RELEASE", "PENDING_DEVELOPER_RELEASE", "PROCESSING_FOR_APP_STORE",
    "PROCESSING_FOR_DISTRIBUTION", "READY_FOR_DISTRIBUTION", "READY_FOR_SALE", "PREORDER_READY_FOR_SALE",
    "REPLACED_WITH_NEW_VERSION", "DEVELOPER_REMOVED_FROM_SALE", "REMOVED_FROM_SALE",
}

def parse(version):
    return tuple(int(part) for part in version.split("."))

def main():
    match = re.search(r'^\s*MARKETING_VERSION:\s*"?([0-9.]+)"?\s*$', (ROOT / "ios/project.yml").read_text(), re.M)
    if not match:
        sys.exit("::error::MARKETING_VERSION not found in ios/project.yml")
    mine = match.group(1)
    if not all(os.environ.get(name) for name in ["ASC_KEY_ID", "ASC_ISSUER_ID", "ASC_KEY_P8", "BUNDLE_ID"]):
        print("::warning::App Store Connect secrets unavailable; app version not checked")
        return
    token = subprocess.check_output([sys.executable, str(Path(__file__).with_name("asc_jwt.py"))], text=True).strip()

    def get(path):
        request = urllib.request.Request("https://api.appstoreconnect.apple.com/v1/" + path,
                                         headers={"Authorization": "Bearer " + token})
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)

    try:
        apps = get("apps?filter%5BbundleId%5D=" + urllib.parse.quote(os.environ["BUNDLE_ID"]))["data"]
        if not apps:
            sys.exit("::error::The App Store Connect key cannot see the app")
        versions = get(f"apps/{apps[0]['id']}/appStoreVersions?filter%5Bplatform%5D=IOS&limit=200")["data"]
    except (urllib.error.URLError, TimeoutError) as error:
        print(f"::warning::App Store Connect unreachable ({type(error).__name__}); app version not checked")
        return

    closed = []
    for v in versions:
        attributes = v["attributes"]
        states = {attributes.get("appStoreState"), attributes.get("appVersionState")}
        if states & CLOSED:
            closed.append(attributes["versionString"])
        print(f"App Store version {attributes['versionString']}: {', '.join(sorted(s for s in states if s))}")
    highest = max(closed, key=parse, default=None)
    if highest and parse(mine) <= parse(highest):
        sys.exit(f"::error::App version {mine} cannot take TestFlight builds: Apple has already approved {highest}. "
                 f"Raise MARKETING_VERSION in ios/project.yml above {highest} in this change.")
    print(f"App version {mine} is open for TestFlight builds (highest approved: {highest or 'none'}).")

main()
