#!/usr/bin/env bash
# Prints the app's Firebase config (GoogleService-Info.plist) for BUNDLE_ID. Needs Google access, so the testflight
# workflow runs it on Linux and hands the result to the Mac: the Mac that builds the app then needs no Google access.
source "$(dirname "$0")/lib.sh"
: "${BUNDLE_ID:?}"
APP_ID=$(api GET "https://firebase.googleapis.com/v1beta1/projects/$P/iosApps" | python3 -c "import json,sys; d=json.load(sys.stdin); print(next((a['appId'] for a in d.get('apps',[]) if a.get('bundleId')==sys.argv[1]),''))" "$BUNDLE_ID")
[[ -n "$APP_ID" ]] || fail "iOS app not registered in Firebase; run the deploy task first"
api GET "https://firebase.googleapis.com/v1beta1/projects/$P/iosApps/$APP_ID/config" \
  | python3 -c "import json,sys,base64; sys.stdout.buffer.write(base64.b64decode(json.load(sys.stdin)['configFileContents']))"
