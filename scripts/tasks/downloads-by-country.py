"""Read-only: App Store first-time downloads and re-downloads of this app by country for the last 14 days
(Apple's daily summary sales reports). Counts only."""
import csv, gzip, io, json, os, subprocess, sys, urllib.error, urllib.parse, urllib.request
from collections import Counter
from datetime import date, timedelta

token = subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), "asc_jwt.py")], capture_output=True, text=True, check=True).stdout.strip()
def get(url, raw=False):
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}", "Accept": "application/a-gzip" if raw else "application/json"})
    with urllib.request.urlopen(req) as r:
        return r.read() if raw else json.load(r)
app_id = os.environ.get("ASC_APP_ID") or get(f"https://api.appstoreconnect.apple.com/v1/apps?filter[bundleId]={os.environ['BUNDLE_ID']}")["data"][0]["id"]
vendor = os.environ.get("ASC_VENDOR_NUMBER") or "93577796"
first, redl, days = Counter(), Counter(), []
for i in range(14, 0, -1):
    d = (date.today() - timedelta(days=i)).isoformat()
    q = urllib.parse.urlencode({"filter[frequency]": "DAILY", "filter[reportType]": "SALES", "filter[reportSubType]": "SUMMARY",
                                "filter[vendorNumber]": vendor, "filter[reportDate]": d, "filter[version]": "1_1"})
    try:
        rows = csv.DictReader(io.StringIO(gzip.decompress(get(f"https://api.appstoreconnect.apple.com/v1/salesReports?{q}", raw=True)).decode()), delimiter="\t")
    except urllib.error.HTTPError as e:
        days.append(f"{d}: no report ({e.code})"); continue
    n = 0
    for row in rows:
        if row.get("Apple Identifier") != str(app_id): continue
        units, ptype, cc = int(float(row.get("Units") or 0)), row.get("Product Type Identifier", ""), row.get("Country Code", "?")
        if ptype in {"1", "1F", "1T"}: first[cc] += units; n += units
        elif ptype in {"3", "3F", "3T"}: redl[cc] += units
    days.append(f"{d}: {n} first-time")
print("\n".join(days))
print("\nFirst-time downloads by country:", dict(first.most_common()) or "none", "total", sum(first.values()))
print("Re-downloads by country:", dict(redl.most_common()) or "none", "total", sum(redl.values()))
