#!/usr/bin/env bash
# Read-only: which accounts match the tester prefixes, and what Garmin state each holds (ids only, no health data).
source "$(dirname "$0")/lib.sh"
step "accounts matching tester prefixes"
BASE="https://firestore.googleapis.com/v1/projects/$P/databases/(default)/documents"
tok=""; : > /tmp/ids.txt
for i in 1 2 3 4 5 6; do
  r=$(api GET "$BASE/users?pageSize=300&showMissing=true${tok:+&pageToken=$tok}")
  echo "${r:0:300}" | grep -i -E "error|message" | head -2 >&2 || true; echo "$r" | python3 -c 'import json,sys; d=json.load(sys.stdin); [print(x["name"].rsplit("/",1)[1]) for x in d.get("documents",[])]' >> /tmp/ids.txt
  tok=$(echo "${r:0:300}" | grep -i -E "error|message" | head -2 >&2 || true; echo "$r" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("nextPageToken",""))')
  [[ -z "$tok" ]] && break
done
echo "total accounts listed: $(wc -l < /tmp/ids.txt)"
for id in $(grep -E '^(be6b008f|46d8a7c9)' /tmp/ids.txt); do
  g=$(api GET "$BASE/users/$id/integrations/garmin" | python3 -c 'import json,sys; d=json.load(sys.stdin); f=d.get("fields",{}); print("garmin doc:", {k:list(v.values())[0] for k,v in f.items() if k in ("status","workouts","days")} if f else "none")')
  echo "$id -> $g"
done
