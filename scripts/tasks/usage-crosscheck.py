"""Weekly usage cross-check: KROK's own counts against Firebase Authentication and Apple's App Store and TestFlight
numbers. Counts only. Exits 1 when the numbers disagree beyond what timing explains or the analytics job is stale."""
import csv, gzip, io, json, os, subprocess, sys, urllib.error, urllib.parse, urllib.request
from datetime import date, timedelta

krok = json.load(open(sys.argv[1]))
failures, warnings = [], []
print(f"Period: {krok['period']['from']} to {krok['period']['to']} (UTC, last 7 complete days)\n")

fresh = krok["rollupFreshHours"]
print(f"Analytics last updated: {'never' if fresh is None else f'{fresh:.1f} hours ago'}")
if fresh is None or fresh > 3:
    failures.append("the analytics job has not run in the last 3 hours")
if krok["daysWithNewCounting"] < krok["daysInPeriod"]:
    warnings.append(f"only {krok['daysWithNewCounting']} of {krok['daysInPeriod']} days use the new counting yet")

k, a = krok["krok"], krok["auth"]
print(f"\nKROK: {k['peopleAllTime']} people all time (excluding internal), {k['newPeople']} new this week, {k['activePeople28d']} active in the last 28 days")
print(f"KROK installs this week by channel: {k['installsByChannel'] or 'none'}")
print(f"Firebase Auth: {a['total']} accounts ({a['apple']} with Apple, {a['anonymousOnly']} install-only, {a['password']} review)")
print(f"  Apple-linked real accounts: {a['appleReal']}; KROK people with an Apple link: {k['peopleAppleLinked']}")
if a["appleReal"] != k["peopleAppleLinked"]:
    warnings.append(f"Firebase Auth has {a['appleReal']} Apple-linked real accounts but KROK records {k['peopleAppleLinked']} "
                    f"({a['appleRealWithoutKrokLink']} not yet recorded; fixed when that person next opens an updated app)")
if a["appleRealWithoutUserDoc"]:
    warnings.append(f"{a['appleRealWithoutUserDoc']} Apple-linked Auth accounts have no KROK account document")

for p in krok["problems"]:
    if p["check"] in {"records_not_stored", "batches_rejected", "uploads_missing", "past_deletion_date", "counts_inconsistent"}:
        failures.append(f"{p['date']}: {p['check']}")

# ---- Apple -------------------------------------------------------------------------------------------
token = subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), "asc_jwt.py")], capture_output=True, text=True, check=True).stdout.strip()

def get(url, raw=False):
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}", "Accept": "application/a-gzip" if raw else "application/json"})
    with urllib.request.urlopen(req) as r:
        return r.read() if raw else json.load(r)

app_id = os.environ.get("ASC_APP_ID") or get(f"https://api.appstoreconnect.apple.com/v1/apps?filter[bundleId]={os.environ['BUNDLE_ID']}")["data"][0]["id"]

# TestFlight: count testers by state, requesting the state field only (no names or emails).
try:
    states, url = {}, f"https://api.appstoreconnect.apple.com/v1/betaTesters?filter[apps]={app_id}&fields[betaTesters]=state&limit=200"
    while url:
        doc = get(url)
        for t in doc.get("data", []):
            s = t.get("attributes", {}).get("state") or "unknown"
            states[s] = states.get(s, 0) + 1
        url = doc.get("links", {}).get("next")
    tf = k["installsByChannel"].get("testflight", 0)
    print(f"\nTestFlight testers by state: {states or 'none'}; KROK TestFlight/App Review installs this week: {tf}")
except urllib.error.HTTPError as e:
    warnings.append(f"TestFlight testers could not be read (HTTP {e.code})")

# App Store: first-time downloads (1, 1F, 1T) and re-downloads (3, 3F, 3T) from the daily summary sales reports.
vendor = os.environ.get("ASC_VENDOR_NUMBER", "").strip()
if not vendor:
    warnings.append("App Store downloads not compared: the ASC_VENDOR_NUMBER secret is not set "
                    "(App Store Connect > Payments and Financial Reports shows the vendor number)")
else:
    first = redl = 0
    missing = []
    start = date.fromisoformat(krok["period"]["from"])
    for i in range(7):
        d = (start + timedelta(days=i)).isoformat()
        q = urllib.parse.urlencode({"filter[frequency]": "DAILY", "filter[reportType]": "SALES", "filter[reportSubType]": "SUMMARY",
                                    "filter[vendorNumber]": vendor, "filter[reportDate]": d, "filter[version]": "1_1"})
        try:
            data = gzip.decompress(get(f"https://api.appstoreconnect.apple.com/v1/salesReports?{q}", raw=True)).decode()
        except urllib.error.HTTPError as e:
            # 404: Apple has no report for that day (no sales, or not published yet).
            if e.code != 404: missing.append(f"{d} (HTTP {e.code})")
            continue
        for row in csv.DictReader(io.StringIO(data), delimiter="\t"):
            if row.get("Apple Identifier") != str(app_id): continue
            units = int(float(row.get("Units") or 0))
            ptype = row.get("Product Type Identifier", "")
            if ptype in {"1", "1F", "1T"}: first += units
            elif ptype in {"3", "3F", "3T"}: redl += units
    store = k["installsByChannel"].get("appstore", 0)
    unknown = k["installsByChannel"].get("unknown", 0)
    print(f"\nApp Store downloads this week: {first} first-time + {redl} re-downloads = {first + redl}; KROK App Store installs: {store}"
          + (f" (+{unknown} from app versions that do not report their channel)" if unknown else ""))
    if missing: warnings.append("some App Store reports could not be read: " + ", ".join(missing))
    if unknown == 0:
        # KROK can be lower (downloaded but never opened) but should never be higher than Apple's downloads.
        if store > first + redl + 2:
            failures.append(f"KROK counts {store} App Store installs but Apple reports {first + redl} downloads")
        elif first + redl >= 10 and store < (first + redl) / 2:
            failures.append(f"KROK counts {store} App Store installs, under half of Apple's {first + redl} downloads (first opens may be lost)")

print()
for w in warnings: print(f"::warning::{w}")
for f in failures: print(f"::error::{f}")
print("Cross-check passed." if not failures else f"Cross-check found {len(failures)} problem(s).")
sys.exit(1 if failures else 0)
