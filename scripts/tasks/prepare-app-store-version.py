"""Creates the iOS App Store version named by MARKETING_VERSION (ios/project.yml) if App Store Connect has none, then
writes its en-US What's New (submission/app-store/whats-new-en-US.txt) and description (listing-en-US.json).
A new version starts with manual release; appstore-submit sets the release type when it submits. Never attaches a
build, submits or releases."""
import json, os, re, subprocess, sys, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
version_string = re.search(r'MARKETING_VERSION:\s*"([^"]+)"', open(os.path.join(ROOT, "ios/project.yml")).read()).group(1)
whats_new = open(os.path.join(ROOT, "submission/app-store/whats-new-en-US.txt")).read().strip()
description = json.load(open(os.path.join(ROOT, "submission/app-store/listing-en-US.json")))["description"]
token = subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), "asc_jwt.py")],
                       capture_output=True, text=True, check=True).stdout.strip()

def call(method, path, body=None):
    req = urllib.request.Request("https://api.appstoreconnect.apple.com" + path, method=method,
                                 data=json.dumps(body).encode() if body else None,
                                 headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} {path} -> HTTP {e.code}: {e.read().decode()[:800]}")

app_id = os.environ.get("ASC_APP_ID") or call("GET", f"/v1/apps?filter[bundleId]={os.environ['BUNDLE_ID']}")["data"][0]["id"]
versions = call("GET", f"/v1/apps/{app_id}/appStoreVersions?filter[platform]=IOS&limit=20")["data"]
version = next((v for v in versions if v["attributes"]["versionString"] == version_string), None)
if version is None:
    version = call("POST", "/v1/appStoreVersions", {"data": {"type": "appStoreVersions",
        "attributes": {"platform": "IOS", "versionString": version_string, "releaseType": "MANUAL"},
        "relationships": {"app": {"data": {"type": "apps", "id": app_id}}}}})["data"]
    print(f"Created App Store version {version_string}")
else:
    state = version["attributes"].get("appStoreState")
    if state not in ("PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED"):
        sys.exit(f"Version {version_string} exists in state {state}; not editable here.")
    print(f"Version {version_string} already exists ({state})")

locs = call("GET", f"/v1/appStoreVersions/{version['id']}/appStoreVersionLocalizations")["data"]
loc = next((l for l in locs if l["attributes"]["locale"] == "en-US"), None)
if loc is None:
    sys.exit("No en-US localization on the new version; App Store Connect did not copy the listing.")
call("PATCH", f"/v1/appStoreVersionLocalizations/{loc['id']}", {"data": {"type": "appStoreVersionLocalizations",
     "id": loc["id"], "attributes": {"whatsNew": whats_new, "description": description}}})

after = call("GET", f"/v1/appStoreVersionLocalizations/{loc['id']}")["data"]["attributes"]
v = call("GET", f"/v1/appStoreVersions/{version['id']}")["data"]["attributes"]
ok = after["whatsNew"] == whats_new and after["description"] == description
print(f"version {v['versionString']}: state={v.get('appStoreState')} release={v['releaseType']}")
print(f"whatsNew: {after['whatsNew']!r}")
print("Developer Mode sentence removed:", "Developer Mode" not in after["description"])
print("verified" if ok else "MISMATCH after update")
sys.exit(0 if ok else 1)
