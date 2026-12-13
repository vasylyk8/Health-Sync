"""Creates the iOS App Store version named by MARKETING_VERSION (ios/project.yml) if App Store Connect has none, then
writes its en-US What's New (submission/app-store/whats-new-en-US.txt), description (listing-en-US.json) and App Review
notes (review-notes-en-US.txt; a new version without review details gets the previous version's contact and sign-in
details, which are never printed).
A new version starts with manual release; appstore-submit sets the release type when it submits. Never attaches a
build, submits or releases."""
import json, os, re, subprocess, sys, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
version_string = re.search(r'MARKETING_VERSION:\s*"([^"]+)"', open(os.path.join(ROOT, "ios/project.yml")).read()).group(1)
whats_new = open(os.path.join(ROOT, "submission/app-store/whats-new-en-US.txt")).read().strip()
description = json.load(open(os.path.join(ROOT, "submission/app-store/listing-en-US.json")))["description"]
review_notes = open(os.path.join(ROOT, "submission/app-store/review-notes-en-US.txt")).read().strip()
if len(review_notes) > 4000:
    sys.exit(f"review-notes-en-US.txt has {len(review_notes)} characters; App Store Connect allows 4000.")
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

# App Review notes live on the version's review details. Copy the other fields from the newest version that has them.
DETAIL_FIELDS = ("contactFirstName", "contactLastName", "contactPhone", "contactEmail", "demoAccountName",
                 "demoAccountPassword", "demoAccountRequired")
def review_detail(version_id):
    req = urllib.request.Request(f"https://api.appstoreconnect.apple.com/v1/appStoreVersions/{version_id}/appStoreReviewDetail",
                                 headers={"Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(req) as r:
            return json.load(r).get("data")
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None
        sys.exit(f"GET review detail -> HTTP {e.code}: {e.read().decode()[:300]}")
detail = review_detail(version["id"])
if detail is None:
    source = next((d for d in (review_detail(v["id"]) for v in versions if v["id"] != version["id"]) if d), None)
    attrs = {k: source["attributes"].get(k) for k in DETAIL_FIELDS} if source else {}
    attrs = {k: v for k, v in attrs.items() if v is not None}
    attrs["notes"] = review_notes
    detail = call("POST", "/v1/appStoreReviewDetails", {"data": {"type": "appStoreReviewDetails", "attributes": attrs,
        "relationships": {"appStoreVersion": {"data": {"type": "appStoreVersions", "id": version["id"]}}}}})["data"]
    print("Created review details" + (" (contact and sign-in copied from the previous version)" if source else " (NO previous details to copy)"))
else:
    call("PATCH", f"/v1/appStoreReviewDetails/{detail['id']}", {"data": {"type": "appStoreReviewDetails", "id": detail["id"],
         "attributes": {"notes": review_notes}}})
detail_after = call("GET", f"/v1/appStoreReviewDetails/{detail['id']}")["data"]["attributes"]
print(f"review notes: {len(detail_after.get('notes') or '')} characters; sign-in details present: "
      f"{bool(detail_after.get('demoAccountName')) and bool(detail_after.get('demoAccountPassword'))}")

after = call("GET", f"/v1/appStoreVersionLocalizations/{loc['id']}")["data"]["attributes"]
v = call("GET", f"/v1/appStoreVersions/{version['id']}")["data"]["attributes"]
ok = (after["whatsNew"] == whats_new and after["description"] == description
      and (detail_after.get("notes") or "").strip() == review_notes)
print(f"version {v['versionString']}: state={v.get('appStoreState')} release={v['releaseType']}")
print(f"whatsNew: {after['whatsNew']!r}")
print("Developer Mode sentence removed:", "Developer Mode" not in after["description"])
print("verified" if ok else "MISMATCH after update")
sys.exit(0 if ok else 1)
