"""Writes the App Review notes for the iOS version named by MARKETING_VERSION (ios/project.yml) from the
"App Review notes" section of docs/APP_STORE.md. If the version has no review detail yet, copies contact and
sign-in details from the newest earlier version. Never prints contact or sign-in details. Never submits."""
import json, os, re, subprocess, sys, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
version_string = re.search(r'MARKETING_VERSION:\s*"([^"]+)"', open(os.path.join(ROOT, "ios/project.yml")).read()).group(1)
doc = open(os.path.join(ROOT, "docs/APP_STORE.md")).read()
section = re.search(r"^## App Review notes[^\n]*\n(.*?)(?=^## )", doc, re.S | re.M).group(1)
notes = re.sub(r"\s*\([^)]*docs/[^)]*\)", "", section.replace("**", "")).strip()
if not 200 < len(notes) <= 4000:
    sys.exit(f"Review notes length {len(notes)} is outside 200-4000 characters")
token = subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), "asc_jwt.py")],
                       capture_output=True, text=True, check=True).stdout.strip()

def call(method, path, body=None, allow404=False):
    req = urllib.request.Request("https://api.appstoreconnect.apple.com" + path, method=method,
                                 data=json.dumps(body).encode() if body else None,
                                 headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        if allow404 and e.code == 404:
            return None
        sys.exit(f"{method} {path} -> HTTP {e.code}: {e.read().decode()[:800]}")

def detail_of(version_id):
    d = call("GET", f"/v1/appStoreVersions/{version_id}/appStoreReviewDetail", allow404=True)
    return d["data"] if d and d.get("data") else None

app_id = os.environ.get("ASC_APP_ID") or call("GET", f"/v1/apps?filter[bundleId]={os.environ['BUNDLE_ID']}")["data"][0]["id"]
versions = call("GET", f"/v1/apps/{app_id}/appStoreVersions?filter[platform]=IOS&limit=20")["data"]
version = next((v for v in versions if v["attributes"]["versionString"] == version_string), None)
if version is None:
    sys.exit(f"No App Store version {version_string}; run prepare-app-store-version first.")
state = version["attributes"].get("appStoreState")
if state not in ("PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED"):
    sys.exit(f"Version {version_string} is in state {state}; not editable here.")

copyright = (version["attributes"].get("copyright") or "").strip()
print(f"copyright: {copyright!r}")
if not re.search(r"\b(19|20)\d\d\b", copyright):
    fixed = os.environ.get("COPYRIGHT", "2026 2ndOp Inc")
    call("PATCH", f"/v1/appStoreVersions/{version['id']}", {"data": {"type": "appStoreVersions",
         "id": version["id"], "attributes": {"copyright": fixed}}})
    print(f"copyright set to {fixed!r}")

detail = detail_of(version["id"])
if detail:
    call("PATCH", f"/v1/appStoreReviewDetails/{detail['id']}", {"data": {"type": "appStoreReviewDetails",
         "id": detail["id"], "attributes": {"notes": notes}}})
    print("Updated existing review detail")
else:
    earlier = sorted((v for v in versions if v["id"] != version["id"]),
                     key=lambda v: v["attributes"].get("createdDate", ""), reverse=True)
    source = next((d for d in (detail_of(v["id"]) for v in earlier) if d), None)
    if source is None:
        sys.exit("No earlier review detail to copy contact and sign-in details from.")
    keep = ("contactFirstName", "contactLastName", "contactPhone", "contactEmail",
            "demoAccountName", "demoAccountPassword", "demoAccountRequired")
    attrs = {k: source["attributes"].get(k) for k in keep if source["attributes"].get(k) is not None}
    attrs["notes"] = notes
    detail = call("POST", "/v1/appStoreReviewDetails", {"data": {"type": "appStoreReviewDetails", "attributes": attrs,
         "relationships": {"appStoreVersion": {"data": {"type": "appStoreVersions", "id": version["id"]}}}}})["data"]
    print("Created review detail (contact and sign-in copied from the previous version)")

after = call("GET", f"/v1/appStoreReviewDetails/{detail['id']}")["data"]["attributes"]
filled = {k: bool(after.get(k)) for k in ("contactEmail", "contactPhone", "demoAccountName", "demoAccountPassword")}
print(f"version {version_string} ({state}): notes {len(after.get('notes') or '')} chars; "
      f"demoAccountRequired={after.get('demoAccountRequired')}; filled={filled}")
ok = after.get("notes") == notes and all(filled.values())
print("verified" if ok else "MISMATCH or missing details")
sys.exit(0 if ok else 1)
