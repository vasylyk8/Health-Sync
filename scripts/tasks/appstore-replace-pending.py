"""Replaces an iOS App Store version that is still waiting for review with the version named by MARKETING_VERSION
(ios/project.yml): cancels that pending review submission, waits until App Store Connect makes the version editable
again, then renames it to MARKETING_VERSION (its listing, notes and settings are kept). Never attaches a build, submits
or releases (prepare-app-store-version and appstore-submit do that). Does nothing if no version is waiting for review."""
import json, os, re, subprocess, sys, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
target = re.search(r'MARKETING_VERSION:\s*"([^"]+)"', open(os.path.join(ROOT, "ios/project.yml")).read()).group(1)
token = subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), "asc_jwt.py")], capture_output=True, text=True, check=True).stdout.strip()

def call(method, path, body=None):
    req = urllib.request.Request("https://api.appstoreconnect.apple.com" + path, method=method,
                                 data=json.dumps(body).encode() if body else None,
                                 headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} {path} -> HTTP {e.code}: {e.read().decode()[:800]}")

app_id = os.environ.get("ASC_APP_ID") or call("GET", f"/v1/apps?filter[bundleId]={os.environ['BUNDLE_ID']}")["data"][0]["id"]
versions = call("GET", f"/v1/apps/{app_id}/appStoreVersions?filter[platform]=IOS&limit=20")["data"]
pending = [v for v in versions if v["attributes"].get("appStoreState") in ("WAITING_FOR_REVIEW", "IN_REVIEW")]
if not pending:
    print("No version is waiting for review; nothing to replace.")
    sys.exit(0)
v = pending[0]
old = v["attributes"]["versionString"]
if v["attributes"]["appStoreState"] == "IN_REVIEW":
    sys.exit(f"Version {old} is already in review; not cancelling it here.")
if old == target:
    sys.exit(f"Version {target} is the one waiting for review; nothing to replace.")
subs = call("GET", f"/v1/reviewSubmissions?filter[app]={app_id}&filter[platform]=IOS&filter[state]=WAITING_FOR_REVIEW")["data"]
if len(subs) != 1:
    sys.exit(f"Expected one waiting review submission, found {len(subs)}.")
call("PATCH", f"/v1/reviewSubmissions/{subs[0]['id']}", {"data": {"type": "reviewSubmissions", "id": subs[0]["id"], "attributes": {"canceled": True}}})
print(f"Cancelled the review submission of {old}")
for _ in range(60):
    state = call("GET", f"/v1/appStoreVersions/{v['id']}")["data"]["attributes"].get("appStoreState")
    if state in ("DEVELOPER_REJECTED", "PREPARE_FOR_SUBMISSION"):
        break
    time.sleep(10)
else:
    sys.exit(f"Version {old} did not become editable (state {state}).")
call("PATCH", f"/v1/appStoreVersions/{v['id']}", {"data": {"type": "appStoreVersions", "id": v["id"], "attributes": {"versionString": target}}})
after = call("GET", f"/v1/appStoreVersions/{v['id']}")["data"]["attributes"]
print(f"Version renamed {old} -> {after['versionString']} (state {after.get('appStoreState')})")
sys.exit(0 if after["versionString"] == target else 1)
