#!/usr/bin/env bash
# Idempotent Firebase/Google Cloud setup. Safe to run on every deploy.
source "$(dirname "$0")/lib.sh"

FB="https://firebase.googleapis.com/v1beta1/projects/$P"

step "Firebase project"
if ! api GET "$FB" | grep -q '"projectId"'; then
  api POST "$FB:addFirebase" '{}' >/dev/null
  echo "Added Firebase to $P (waiting 30s)"; sleep 30
fi

step "Firestore (eur3)"
gcloud firestore databases describe --database='(default)' >/dev/null 2>&1 || \
  gcloud firestore databases create --database='(default)' --location=eur3 --type=firestore-native --quiet

step "Buckets (EU, no soft delete so deletions are final)"
for B in "$INCOMING" "$DATA"; do
  gcloud storage buckets describe "gs://$B" >/dev/null 2>&1 || \
    gcloud storage buckets create "gs://$B" --location="$REGION" --uniform-bucket-level-access --public-access-prevention --soft-delete-duration=0
done
cat > /tmp/lifecycle.json <<'JSON'
{"rule":[{"action":{"type":"Delete"},"condition":{"age":7}}]}
JSON
gcloud storage buckets update "gs://$INCOMING" --lifecycle-file=/tmp/lifecycle.json --soft-delete-duration=0 >/dev/null
gcloud storage buckets update "gs://$DATA" --soft-delete-duration=0 >/dev/null
# Uploads bucket is served by Firebase Storage (security rules); the data bucket never is.
api POST "https://firebasestorage.googleapis.com/v1beta/projects/$P/buckets/$INCOMING:addFirebase" '{}' >/dev/null || true
step "Service agents needed by Cloud Functions triggers"
PN="$(gcloud projects describe "$P" --format='value(projectNumber)')"
# Enabling Compute creates the default compute service account that Eventarc checks for.
gcloud services enable compute.googleapis.com --quiet
gcloud beta services identity create --service=pubsub.googleapis.com --quiet >/dev/null 2>&1 || true
gcloud beta services identity create --service=eventarc.googleapis.com --quiet >/dev/null 2>&1 || true
# Asking Cloud Storage for its service account creates it.
echo "Storage service agent: $(api GET "https://storage.googleapis.com/storage/v1/projects/$P/serviceAccount" | tr -d '\n' | head -c 300)"
grant() { # member role
  for attempt in 1 2 3 4 5 6; do
    if gcloud projects add-iam-policy-binding "$P" --member="$1" --role="$2" --condition=None --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 to $1"; return 0; fi
    echo "  waiting to grant $2 to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 20
  done
  echo "::warning::could not grant $2 to $1"; return 0
}
grant "serviceAccount:service-$PN@gs-project-accounts.iam.gserviceaccount.com" roles/pubsub.publisher
grant "serviceAccount:service-$PN@gcp-sa-pubsub.iam.gserviceaccount.com" roles/iam.serviceAccountTokenCreator
grant "serviceAccount:$PN-compute@developer.gserviceaccount.com" roles/run.invoker
grant "serviceAccount:$PN-compute@developer.gserviceaccount.com" roles/eventarc.eventReceiver
grant "serviceAccount:service-$PN@gcp-sa-eventarc.iam.gserviceaccount.com" roles/eventarc.serviceAgent
# Functions run as the runtime account, and Eventarc delivers upload events as that account too.
RUNTIME="${GCP_RUNTIME_SA:?GCP_RUNTIME_SA secret missing}"
grant "serviceAccount:$RUNTIME" roles/run.invoker
grant "serviceAccount:$RUNTIME" roles/eventarc.eventReceiver
# "Delete All My Data" queues a Cloud Task from a function running as this account, and the task runs as
# the same account. Without these two the queue call fails with a 403 (iam.serviceAccounts.actAs) and the
# account is left half-deleted.
grant "serviceAccount:$RUNTIME" roles/cloudtasks.enqueuer
if gcloud iam service-accounts add-iam-policy-binding "$RUNTIME" --member="serviceAccount:$RUNTIME" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err; then
  echo "granted roles/iam.serviceAccountUser on $RUNTIME to itself"
else
  echo "::warning::could not let $RUNTIME act as itself: $(tail -1 /tmp/iam.err)"
fi
# New projects build functions with the default compute account, which needs these roles.
for role in roles/cloudbuild.builds.builder roles/logging.logWriter roles/artifactregistry.writer roles/storage.objectViewer; do
  grant "serviceAccount:$PN-compute@developer.gserviceaccount.com" "$role"
done

step "Billing export dataset (spending tracker, docs/COSTS.md)"
# The owner points Cloud Billing's "Detailed usage cost" export at this dataset once (docs/SETUP.md). The cost job
# (runtime account) and the cost-check task (deploy account) only read it. Tables are a few MB: within the free tier.
gcloud services enable bigquery.googleapis.com --quiet
DEPLOYER="${GCP_DEPLOY_SA:-$(gcloud config get-value account 2>/dev/null)}"
grant "serviceAccount:$DEPLOYER" roles/bigquery.user
grant "serviceAccount:$DEPLOYER" roles/bigquery.dataViewer
# cost-alert-test writes one test "cost problem" log line to prove the alert email arrives.
grant "serviceAccount:$DEPLOYER" roles/logging.logWriter
grant "serviceAccount:$RUNTIME" roles/bigquery.jobUser
grant "serviceAccount:$RUNTIME" roles/bigquery.dataViewer
BQ="https://bigquery.googleapis.com/bigquery/v2/projects/$P/datasets"
if api GET "$BQ/billing_export" | grep -q '"datasetReference"'; then
  echo "dataset billing_export exists"
else
  for attempt in 1 2 3 4 5 6; do
    out=$(api POST "$BQ" '{"datasetReference":{"datasetId":"billing_export"},"location":"EU","description":"Cloud Billing detailed usage cost export, read by the KROK spending tracker"}')
    if echo "$out" | grep -q '"datasetReference"'; then echo "created dataset billing_export (EU)"; break; fi
    # A role granted a moment ago can take a minute to apply.
    if [[ $attempt == 6 ]]; then echo "::warning::could not create the billing_export dataset; the spending tracker will report it as not connected"; break; fi
    echo "  waiting to create dataset billing_export (attempt $attempt): $(echo "$out" | tr -d '\n' | head -c 200)"; sleep 20
  done
fi

step "Final Surge: login key and sync identity (docs/FINAL_SURGE.md)"
# The Final Surge login a user enters is encrypted with this key. The shared runtime account may only encrypt; only the
# dedicated sync account (which runs nothing but finalSurgeSyncTask) may decrypt. Any step that fails leaves a warning
# and the feature reports "not available" or a sync error instead of breaking the deploy.
gcloud services enable cloudkms.googleapis.com --quiet
FS_RING=krok FS_KEY=finalsurge-login
gcloud kms keyrings describe "$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keyrings create "$FS_RING" --location="$REGION" --quiet || echo "::warning::could not create key ring $FS_RING"
gcloud kms keys describe "$FS_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$FS_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $FS_KEY"
FS_SA_NAME=krok-finalsurge-sync
FS_SA="$FS_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$FS_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$FS_SA_NAME" --display-name="KROK Final Surge sync (only identity that can decrypt Final Surge logins)" --quiet || \
  echo "::warning::could not create $FS_SA"
key_grant() { # member role
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$FS_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $FS_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $FS_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $FS_KEY to $1"; return 0
}
key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
key_grant "serviceAccount:$FS_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
# Firestore (plans and sync state), queueing its own follow-up task, being invoked by Cloud Tasks, writing logs.
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$FS_SA" "$role"; done
for member in "serviceAccount:$FS_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$FS_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $FS_SA to $member" || echo "::warning::could not let $member act as $FS_SA: $(tail -1 /tmp/iam.err)"
done
# deploy.sh runs the sync task as the dedicated account only when the deployer may act as it; otherwise as the runtime
# account, which cannot decrypt (syncs then fail safely with a "crypto" error and the deploy still succeeds).
if gcloud iam service-accounts get-iam-policy "$FS_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$FS_SA" > /tmp/finalsurge-sa
else
  echo "::warning::Final Surge sync identity is not ready; Final Surge syncs will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/finalsurge-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$FS_KEY" > /tmp/finalsurge-key

step "Intervals.icu: token key, sync identity and client secret (docs/INTERVALS.md)"
# Same model as Final Surge: the runtime account may only encrypt access tokens; only krok-intervals-sync (which runs
# nothing but intervalsSyncTask and intervalsUpload) may decrypt them. Failures warn and leave the feature unavailable, never break the deploy.
ICU_KEY=intervals-token
gcloud kms keys describe "$ICU_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$ICU_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $ICU_KEY"
ICU_SA_NAME=krok-intervals-sync
ICU_SA="$ICU_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$ICU_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$ICU_SA_NAME" --display-name="KROK Intervals.icu sync (only identity that can decrypt Intervals.icu tokens)" --quiet || \
  echo "::warning::could not create $ICU_SA"
icu_key_grant() { # member role
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$ICU_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $ICU_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $ICU_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $ICU_KEY to $1"; return 0
}
icu_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
icu_key_grant "serviceAccount:$ICU_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$ICU_SA" "$role"; done
# Sending workouts checks each one against KROK's synced copy (data bucket), as Strava's push does.
gcloud storage buckets add-iam-policy-binding "gs://$DATA" --member="serviceAccount:$ICU_SA" --role=roles/storage.objectViewer --quiet >/dev/null 2>&1 \
  && echo "granted objectViewer on $DATA to $ICU_SA" || echo "::warning::could not let $ICU_SA read $DATA"
for member in "serviceAccount:$ICU_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$ICU_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $ICU_SA to $member" || echo "::warning::could not let $member act as $ICU_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$ICU_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$ICU_SA" > /tmp/intervals-sa
else
  echo "::warning::Intervals.icu sync identity is not ready; Intervals.icu syncs will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/intervals-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$ICU_KEY" > /tmp/intervals-key
# KROK's client secret: from the INTERVALS_CLIENT_SECRET GitHub secret into Secret Manager (never into function env).
gcloud services enable secretmanager.googleapis.com --quiet
if [[ -n "${INTERVALS_CLIENT_SECRET:-}" ]]; then
  gcloud secrets describe intervals-client-secret >/dev/null 2>&1 || \
    gcloud secrets create intervals-client-secret --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create intervals-client-secret"
  if [[ "$(gcloud secrets versions access latest --secret=intervals-client-secret 2>/dev/null || true)" != "$INTERVALS_CLIENT_SECRET" ]]; then
    printf '%s' "$INTERVALS_CLIENT_SECRET" | gcloud secrets versions add intervals-client-secret --data-file=- --quiet >/dev/null && echo "stored a new Intervals.icu client secret version" \
      || echo "::warning::could not store the Intervals.icu client secret"
  fi
  gcloud secrets add-iam-policy-binding intervals-client-secret --member="serviceAccount:$RUNTIME" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 \
    || echo "::warning::could not let the runtime account read the Intervals.icu client secret"
fi
# Sign-in attempts expire after 10 minutes; Firestore's TTL removes them a day later.
gcloud firestore fields ttls update deleteAt --collection-group=intervalsAttempts --enable-ttl --async --quiet >/dev/null 2>&1 || echo "::warning::could not set the TTL on intervalsAttempts"

step "Polar: token key, sync identity and secrets (docs/integrations/plans/polar.md)"
# Same model as Intervals.icu: the runtime account may only encrypt Polar tokens; only krok-polar-sync
# (which runs nothing but polarSyncTask) may decrypt them. Failures warn and leave Polar unavailable.
POLAR_KEY=polar-token
gcloud kms keys describe "$POLAR_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$POLAR_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $POLAR_KEY"
POLAR_SA_NAME=krok-polar-sync
POLAR_SA="$POLAR_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$POLAR_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$POLAR_SA_NAME" --display-name="KROK Polar sync (only identity that can decrypt Polar tokens)" --quiet || \
  echo "::warning::could not create $POLAR_SA"
polar_key_grant() { # member role
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$POLAR_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $POLAR_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $POLAR_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $POLAR_KEY to $1"; return 0
}
polar_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
polar_key_grant "serviceAccount:$POLAR_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$POLAR_SA" "$role"; done
gcloud storage buckets add-iam-policy-binding "gs://$P-data" --member="serviceAccount:$POLAR_SA" --role=roles/storage.objectAdmin --quiet >/dev/null 2>&1 \
  || echo "::warning::could not grant $POLAR_SA access to gs://$P-data"
for member in "serviceAccount:$POLAR_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$POLAR_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $POLAR_SA to $member" || echo "::warning::could not let $member act as $POLAR_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$POLAR_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$POLAR_SA" > /tmp/polar-sa
else
  echo "::warning::Polar sync identity is not ready; Polar syncs will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/polar-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$POLAR_KEY" > /tmp/polar-key
polar_secret() { # secret_name env_val readers...
  local name=$1 val=$2; shift 2
  [[ -n "$val" ]] || return 0
  gcloud secrets describe "$name" >/dev/null 2>&1 || \
    gcloud secrets create "$name" --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create $name"
  if [[ "$(gcloud secrets versions access latest --secret="$name" 2>/dev/null || true)" != "$val" ]]; then
    printf '%s' "$val" | gcloud secrets versions add "$name" --data-file=- --quiet >/dev/null && echo "stored a new $name version" \
      || echo "::warning::could not store $name"
  fi
  for reader in "$@"; do
    gcloud secrets add-iam-policy-binding "$name" --member="serviceAccount:$reader" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 \
      || echo "::warning::could not let $reader read $name"
  done
}
polar_secret polar-client-secret "${POLAR_CLIENT_SECRET:-}" "$RUNTIME" "$POLAR_SA"
polar_secret polar-v3-client-secret "${POLAR_V3_CLIENT_SECRET:-}" "$RUNTIME" "$POLAR_SA"
polar_secret polar-webhook-secret "${POLAR_WEBHOOK_SECRET:-}" "$RUNTIME"
gcloud firestore fields ttls update deleteAt --collection-group=polarAttempts --enable-ttl --async --quiet >/dev/null 2>&1 || echo "::warning::could not set the TTL on polarAttempts"
step "Concept2 Logbook: token key, sync identity, client secret (docs/integrations/plans/concept2.md)"
# Runtime account may only encrypt Concept2 tokens; only krok-concept2-sync (which runs nothing but concept2SyncTask)
# may decrypt them. Failures warn and leave the feature unavailable, never break the deploy.
C2_KEY=concept2-token
gcloud kms keys describe "$C2_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$C2_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $C2_KEY"
C2_SA_NAME=krok-concept2-sync
C2_SA="$C2_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$C2_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$C2_SA_NAME" --display-name="KROK Concept2 sync (only identity that can decrypt Concept2 tokens)" --quiet || \
  echo "::warning::could not create $C2_SA"
c2_key_grant() { # member role
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$C2_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $C2_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $C2_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $C2_KEY to $1"; return 0
}
c2_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
c2_key_grant "serviceAccount:$C2_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$C2_SA" "$role"; done
gcloud storage buckets add-iam-policy-binding "gs://$DATA" --member="serviceAccount:$C2_SA" --role=roles/storage.objectAdmin --quiet >/dev/null 2>&1 \
  && echo "granted objectAdmin on $DATA to $C2_SA" || echo "::warning::could not let $C2_SA write $DATA"
for member in "serviceAccount:$C2_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$C2_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $C2_SA to $member" || echo "::warning::could not let $member act as $C2_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$C2_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$C2_SA" > /tmp/concept2-sa
else
  echo "::warning::Concept2 sync identity is not ready; Concept2 syncs will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/concept2-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$C2_KEY" > /tmp/concept2-key
if [[ -n "${CONCEPT2_CLIENT_SECRET:-}" ]]; then
  gcloud secrets describe concept2-client-secret >/dev/null 2>&1 || \
    gcloud secrets create concept2-client-secret --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create concept2-client-secret"
  if [[ "$(gcloud secrets versions access latest --secret=concept2-client-secret 2>/dev/null || true)" != "$CONCEPT2_CLIENT_SECRET" ]]; then
    printf '%s' "$CONCEPT2_CLIENT_SECRET" | gcloud secrets versions add concept2-client-secret --data-file=- --quiet >/dev/null && echo "stored a new Concept2 client secret version" \
      || echo "::warning::could not store the Concept2 client secret"
  fi
  for member in "serviceAccount:$RUNTIME" "serviceAccount:$C2_SA"; do
    gcloud secrets add-iam-policy-binding concept2-client-secret --member="$member" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 \
      || echo "::warning::could not let $member read the Concept2 client secret"
  done
fi
gcloud firestore fields ttls update deleteAt --collection-group=concept2Attempts --enable-ttl --async --quiet >/dev/null 2>&1 || echo "::warning::could not set the TTL on concept2Attempts"
step "Lyfta: token key, sync identity and optional client secret (docs/integrations/plans/lyfta.md)"
# Same model as Intervals.icu: the runtime account may only encrypt tokens; only krok-lyfta-sync (lyftaSyncTask)
# may decrypt them and write ext.lyfta.workout Parquet files into the data bucket.
LY_KEY=lyfta-token
gcloud kms keys describe "$LY_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$LY_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $LY_KEY"
LY_SA_NAME=krok-lyfta-sync
LY_SA="$LY_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$LY_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$LY_SA_NAME" --display-name="KROK Lyfta sync (only identity that can decrypt Lyfta tokens)" --quiet || \
  echo "::warning::could not create $LY_SA"
ly_key_grant() { # member role
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$LY_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $LY_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $LY_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $LY_KEY to $1"; return 0
}
ly_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
ly_key_grant "serviceAccount:$LY_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$LY_SA" "$role"; done
# Sync writes ext.lyfta.workout Parquet files into the data bucket.
gcloud storage buckets add-iam-policy-binding "gs://$DATA" --member="serviceAccount:$LY_SA" --role=roles/storage.objectUser --quiet >/dev/null 2>&1 \
  && echo "granted objectUser on $DATA to $LY_SA" || echo "::warning::could not let $LY_SA write $DATA"
for member in "serviceAccount:$LY_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$LY_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $LY_SA to $member" || echo "::warning::could not let $member act as $LY_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$LY_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$LY_SA" > /tmp/lyfta-sa
else
  echo "::warning::Lyfta sync identity is not ready; Lyfta syncs will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/lyfta-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$LY_KEY" > /tmp/lyfta-key
if [[ -n "${LYFTA_CLIENT_SECRET:-}" ]]; then
  gcloud secrets describe lyfta-client-secret >/dev/null 2>&1 || \
    gcloud secrets create lyfta-client-secret --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create lyfta-client-secret"
  if [[ "$(gcloud secrets versions access latest --secret=lyfta-client-secret 2>/dev/null || true)" != "$LYFTA_CLIENT_SECRET" ]]; then
    printf '%s' "$LYFTA_CLIENT_SECRET" | gcloud secrets versions add lyfta-client-secret --data-file=- --quiet >/dev/null && echo "stored a new Lyfta client secret version" \
      || echo "::warning::could not store the Lyfta client secret"
  fi
  for member in "serviceAccount:$RUNTIME" "serviceAccount:$LY_SA"; do
    gcloud secrets add-iam-policy-binding lyfta-client-secret --member="$member" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 \
      || echo "::warning::could not let $member read lyfta-client-secret"
  done
fi
gcloud firestore fields ttls update deleteAt --collection-group=lyftaAttempts --enable-ttl --async --quiet >/dev/null 2>&1 || echo "::warning::could not set the TTL on lyftaAttempts"

step "Google Health: token key, sync identity and client secret (docs/integrations/plans/google-health.md)"
# Same model as Lyfta: the runtime account may only encrypt tokens; only krok-googlehealth-sync (googleHealthSyncTask)
# may decrypt them and write ext.googlehealth.workout and .daily Parquet files into the data bucket.
GH_KEY=googlehealth-token
gcloud kms keys describe "$GH_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$GH_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $GH_KEY"
GH_SA_NAME=krok-googlehealth-sync
GH_SA="$GH_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$GH_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$GH_SA_NAME" --display-name="KROK Google Health sync (only identity that can decrypt Google Health tokens)" --quiet || \
  echo "::warning::could not create $GH_SA"
gh_key_grant() { # member role
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$GH_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $GH_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $GH_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $GH_KEY to $1"; return 0
}
gh_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
gh_key_grant "serviceAccount:$GH_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$GH_SA" "$role"; done
# Sync writes ext.googlehealth.* Parquet files into the data bucket.
gcloud storage buckets add-iam-policy-binding "gs://$DATA" --member="serviceAccount:$GH_SA" --role=roles/storage.objectUser --quiet >/dev/null 2>&1 \
  && echo "granted objectUser on $DATA to $GH_SA" || echo "::warning::could not let $GH_SA write $DATA"
for member in "serviceAccount:$GH_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$GH_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $GH_SA to $member" || echo "::warning::could not let $member act as $GH_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$GH_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$GH_SA" > /tmp/googlehealth-sa
else
  echo "::warning::Google Health sync identity is not ready; Google Health syncs will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/googlehealth-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$GH_KEY" > /tmp/googlehealth-key
if [[ -n "${GOOGLE_HEALTH_CLIENT_SECRET:-}" ]]; then
  gcloud secrets describe googlehealth-client-secret >/dev/null 2>&1 || \
    gcloud secrets create googlehealth-client-secret --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create googlehealth-client-secret"
  if [[ "$(gcloud secrets versions access latest --secret=googlehealth-client-secret 2>/dev/null || true)" != "$GOOGLE_HEALTH_CLIENT_SECRET" ]]; then
    printf '%s' "$GOOGLE_HEALTH_CLIENT_SECRET" | gcloud secrets versions add googlehealth-client-secret --data-file=- --quiet >/dev/null && echo "stored a new Google Health client secret version" \
      || echo "::warning::could not store the Google Health client secret"
  fi
  for member in "serviceAccount:$RUNTIME" "serviceAccount:$GH_SA"; do
    gcloud secrets add-iam-policy-binding googlehealth-client-secret --member="$member" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 \
      || echo "::warning::could not let $member read googlehealth-client-secret"
  done
fi
gcloud firestore fields ttls update deleteAt --collection-group=googleHealthAttempts --enable-ttl --async --quiet >/dev/null 2>&1 || echo "::warning::could not set the TTL on googleHealthAttempts"

step "Airthings: credentials key and sync identity (docs/integrations/plans/airthings.md)"
# Same model as Google Health: the runtime account may only encrypt the Client ID and Secret the user pastes; only
# krok-airthings-sync (airthingsSyncTask) may decrypt them and write ext.airthings.daily Parquet files into the data bucket.
# Nothing to store here: the secrets belong to each user's own Airthings API client.
AT_KEY=airthings-credentials
gcloud kms keys describe "$AT_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$AT_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $AT_KEY"
AT_SA_NAME=krok-airthings-sync
AT_SA="$AT_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$AT_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$AT_SA_NAME" --display-name="KROK Airthings sync (only identity that can decrypt Airthings credentials)" --quiet || \
  echo "::warning::could not create $AT_SA"
at_key_grant() { # member role
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$AT_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $AT_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $AT_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $AT_KEY to $1"; return 0
}
at_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
at_key_grant "serviceAccount:$AT_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$AT_SA" "$role"; done
# Sync writes ext.airthings.* Parquet files into the data bucket.
gcloud storage buckets add-iam-policy-binding "gs://$DATA" --member="serviceAccount:$AT_SA" --role=roles/storage.objectUser --quiet >/dev/null 2>&1 \
  && echo "granted objectUser on $DATA to $AT_SA" || echo "::warning::could not let $AT_SA write $DATA"
for member in "serviceAccount:$AT_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$AT_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $AT_SA to $member" || echo "::warning::could not let $member act as $AT_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$AT_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$AT_SA" > /tmp/airthings-sa
else
  echo "::warning::Airthings sync identity is not ready; Airthings syncs will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/airthings-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$AT_KEY" > /tmp/airthings-key

step "Withings: token key, sync identity, client secret (docs/integrations/plans/withings.md)"
# Runtime account may only encrypt Withings tokens; only krok-withings-sync (which runs nothing but withingsSyncTask)
# may decrypt them. Failures warn and leave the feature unavailable, never break the deploy.
WT_KEY=withings-token
gcloud kms keys describe "$WT_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$WT_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $WT_KEY"
WT_SA_NAME=krok-withings-sync
WT_SA="$WT_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$WT_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$WT_SA_NAME" --display-name="KROK Withings sync (only identity that can decrypt Withings tokens)" --quiet || \
  echo "::warning::could not create $WT_SA"
wt_key_grant() { # member role
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$WT_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $WT_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $WT_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $WT_KEY to $1"; return 0
}
wt_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
wt_key_grant "serviceAccount:$WT_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$WT_SA" "$role"; done
gcloud storage buckets add-iam-policy-binding "gs://$DATA" --member="serviceAccount:$WT_SA" --role=roles/storage.objectAdmin --quiet >/dev/null 2>&1 \
  && echo "granted objectAdmin on $DATA to $WT_SA" || echo "::warning::could not let $WT_SA write $DATA"
for member in "serviceAccount:$WT_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$WT_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $WT_SA to $member" || echo "::warning::could not let $member act as $WT_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$WT_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$WT_SA" > /tmp/withings-sa
else
  echo "::warning::Withings sync identity is not ready; Withings syncs will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/withings-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$WT_KEY" > /tmp/withings-key
if [[ -n "${WITHINGS_CLIENT_SECRET:-}" ]]; then
  gcloud secrets describe withings-client-secret >/dev/null 2>&1 || \
    gcloud secrets create withings-client-secret --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create withings-client-secret"
  if [[ "$(gcloud secrets versions access latest --secret=withings-client-secret 2>/dev/null || true)" != "$WITHINGS_CLIENT_SECRET" ]]; then
    printf '%s' "$WITHINGS_CLIENT_SECRET" | gcloud secrets versions add withings-client-secret --data-file=- --quiet >/dev/null && echo "stored a new Withings client secret version" \
      || echo "::warning::could not store the Withings client secret"
  fi
  for member in "serviceAccount:$RUNTIME" "serviceAccount:$WT_SA"; do
    gcloud secrets add-iam-policy-binding withings-client-secret --member="$member" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 \
      || echo "::warning::could not let $member read the Withings client secret"
  done
fi
gcloud firestore fields ttls update deleteAt --collection-group=withingsAttempts --enable-ttl --async --quiet >/dev/null 2>&1 || echo "::warning::could not set the TTL on withingsAttempts"

step "Wahoo: token key, sync identity, client & webhook secrets (docs/integrations/plans/wahoo.md)"
WH_KEY=wahoo-token
gcloud kms keys describe "$WH_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$WH_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $WH_KEY"
WH_SA_NAME=krok-wahoo-sync
WH_SA="$WH_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$WH_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$WH_SA_NAME" --display-name="KROK Wahoo sync (only identity that can decrypt Wahoo tokens)" --quiet || \
  echo "::warning::could not create $WH_SA"
wh_key_grant() { # member role
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$WH_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $WH_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $WH_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $WH_KEY to $1"; return 0
}
wh_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
wh_key_grant "serviceAccount:$WH_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$WH_SA" "$role"; done
gcloud storage buckets add-iam-policy-binding "gs://$DATA" --member="serviceAccount:$WH_SA" --role=roles/storage.objectAdmin --quiet >/dev/null 2>&1 \
  && echo "granted objectAdmin on $DATA to $WH_SA" || echo "::warning::could not let $WH_SA write $DATA"
for member in "serviceAccount:$WH_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$WH_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $WH_SA to $member" || echo "::warning::could not let $member act as $WH_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$WH_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$WH_SA" > /tmp/wahoo-sa
else
  echo "::warning::Wahoo sync identity is not ready; Wahoo syncs will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/wahoo-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$WH_KEY" > /tmp/wahoo-key
if [[ -n "${WAHOO_CLIENT_SECRET:-}" ]]; then
  gcloud secrets describe wahoo-client-secret >/dev/null 2>&1 || \
    gcloud secrets create wahoo-client-secret --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create wahoo-client-secret"
  if [[ "$(gcloud secrets versions access latest --secret=wahoo-client-secret 2>/dev/null || true)" != "$WAHOO_CLIENT_SECRET" ]]; then
    printf '%s' "$WAHOO_CLIENT_SECRET" | gcloud secrets versions add wahoo-client-secret --data-file=- --quiet >/dev/null && echo "stored a new Wahoo client secret version" \
      || echo "::warning::could not store the Wahoo client secret"
  fi
  for member in "serviceAccount:$RUNTIME" "serviceAccount:$WH_SA"; do
    gcloud secrets add-iam-policy-binding wahoo-client-secret --member="$member" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 \
      || echo "::warning::could not let $member read the Wahoo client secret"
  done
fi
if [[ -n "${WAHOO_WEBHOOK_TOKEN:-}" ]]; then
  gcloud secrets describe wahoo-webhook-token >/dev/null 2>&1 || \
    gcloud secrets create wahoo-webhook-token --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create wahoo-webhook-token"
  if [[ "$(gcloud secrets versions access latest --secret=wahoo-webhook-token 2>/dev/null || true)" != "$WAHOO_WEBHOOK_TOKEN" ]]; then
    printf '%s' "$WAHOO_WEBHOOK_TOKEN" | gcloud secrets versions add wahoo-webhook-token --data-file=- --quiet >/dev/null && echo "stored a new Wahoo webhook token version" \
      || echo "::warning::could not store the Wahoo webhook token"
  fi
  gcloud secrets add-iam-policy-binding wahoo-webhook-token --member="serviceAccount:$RUNTIME" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 \
    || echo "::warning::could not let $RUNTIME read the Wahoo webhook token"
fi
gcloud firestore fields ttls update deleteAt --collection-group=wahooAttempts --enable-ttl --async --quiet >/dev/null 2>&1 || echo "::warning::could not set the TTL on wahooAttempts"

step "Suunto: token key, sync identity, client, subscription & webhook secrets (docs/integrations/plans/suunto.md)"
SUUNTO_KEY=suunto-token
gcloud kms keys describe "$SUUNTO_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$SUUNTO_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $SUUNTO_KEY"
SUUNTO_SA_NAME=krok-suunto-sync
SUUNTO_SA="$SUUNTO_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$SUUNTO_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$SUUNTO_SA_NAME" --display-name="KROK Suunto sync (only identity that can decrypt Suunto tokens)" --quiet || \
  echo "::warning::could not create $SUUNTO_SA"
suunto_key_grant() { # member role
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$SUUNTO_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $SUUNTO_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $SUUNTO_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $SUUNTO_KEY to $1"; return 0
}
suunto_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
suunto_key_grant "serviceAccount:$SUUNTO_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$SUUNTO_SA" "$role"; done
gcloud storage buckets add-iam-policy-binding "gs://$DATA" --member="serviceAccount:$SUUNTO_SA" --role=roles/storage.objectAdmin --quiet >/dev/null 2>&1 \
  && echo "granted objectAdmin on $DATA to $SUUNTO_SA" || echo "::warning::could not let $SUUNTO_SA write $DATA"
for member in "serviceAccount:$SUUNTO_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$SUUNTO_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $SUUNTO_SA to $member" || echo "::warning::could not let $member act as $SUUNTO_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$SUUNTO_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$SUUNTO_SA" > /tmp/suunto-sa
else
  echo "::warning::Suunto sync identity is not ready; Suunto syncs will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/suunto-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$SUUNTO_KEY" > /tmp/suunto-key
if [[ -n "${SUUNTO_CLIENT_SECRET:-}" ]]; then
  gcloud secrets describe suunto-client-secret >/dev/null 2>&1 || \
    gcloud secrets create suunto-client-secret --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create suunto-client-secret"
  if [[ "$(gcloud secrets versions access latest --secret=suunto-client-secret 2>/dev/null || true)" != "$SUUNTO_CLIENT_SECRET" ]]; then
    printf '%s' "$SUUNTO_CLIENT_SECRET" | gcloud secrets versions add suunto-client-secret --data-file=- --quiet >/dev/null && echo "stored a new Suunto client secret version" \
      || echo "::warning::could not store the Suunto client secret"
  fi
  for member in "serviceAccount:$RUNTIME" "serviceAccount:$SUUNTO_SA"; do
    gcloud secrets add-iam-policy-binding suunto-client-secret --member="$member" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 \
      || echo "::warning::could not let $member read the Suunto client secret"
  done
fi
if [[ -n "${SUUNTO_SUBSCRIPTION_KEY:-}" ]]; then
  gcloud secrets describe suunto-subscription-key >/dev/null 2>&1 || \
    gcloud secrets create suunto-subscription-key --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create suunto-subscription-key"
  if [[ "$(gcloud secrets versions access latest --secret=suunto-subscription-key 2>/dev/null || true)" != "$SUUNTO_SUBSCRIPTION_KEY" ]]; then
    printf '%s' "$SUUNTO_SUBSCRIPTION_KEY" | gcloud secrets versions add suunto-subscription-key --data-file=- --quiet >/dev/null && echo "stored a new Suunto subscription key version" \
      || echo "::warning::could not store the Suunto subscription key"
  fi
  gcloud secrets add-iam-policy-binding suunto-subscription-key --member="serviceAccount:$SUUNTO_SA" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 \
    || echo "::warning::could not let $SUUNTO_SA read the Suunto subscription key"
fi
if [[ -n "${SUUNTO_WEBHOOK_SECRET:-}" ]]; then
  gcloud secrets describe suunto-webhook-secret >/dev/null 2>&1 || \
    gcloud secrets create suunto-webhook-secret --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create suunto-webhook-secret"
  if [[ "$(gcloud secrets versions access latest --secret=suunto-webhook-secret 2>/dev/null || true)" != "$SUUNTO_WEBHOOK_SECRET" ]]; then
    printf '%s' "$SUUNTO_WEBHOOK_SECRET" | gcloud secrets versions add suunto-webhook-secret --data-file=- --quiet >/dev/null && echo "stored a new Suunto webhook secret version" \
      || echo "::warning::could not store the Suunto webhook secret"
  fi
  gcloud secrets add-iam-policy-binding suunto-webhook-secret --member="serviceAccount:$RUNTIME" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 \
    || echo "::warning::could not let $RUNTIME read the Suunto webhook secret"
fi
gcloud firestore fields ttls update deleteAt --collection-group=suuntoAttempts --enable-ttl --async --quiet >/dev/null 2>&1 || echo "::warning::could not set the TTL on suuntoAttempts"

step "Strava push: token key, upload identity, client secret (docs/STRAVA.md)"
# Strava tokens are encrypted with their own key. The runtime account may only encrypt (connect); only the dedicated
# Strava account (upload, status checks, revoke) may decrypt. Every step warns instead of failing the deploy; the
# feature stays off (STRAVA_ENABLED) and answers "not available" until all of this exists.
SV_KEY=strava-token
gcloud kms keys describe "$SV_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$SV_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $SV_KEY"
SV_SA_NAME=krok-strava-push
SV_SA="$SV_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$SV_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$SV_SA_NAME" --display-name="KROK Strava push (only identity that can decrypt Strava tokens)" --quiet || \
  echo "::warning::could not create $SV_SA"
sv_key_grant() { # member role
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$SV_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $SV_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $SV_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $SV_KEY to $1"; return 0
}
sv_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
sv_key_grant "serviceAccount:$SV_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
# Firestore (connection, deliveries), reading the synced workout (data bucket), queueing its checks, being invoked
# (callable and Cloud Tasks), writing logs.
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$SV_SA" "$role"; done
gcloud storage buckets add-iam-policy-binding "gs://$DATA" --member="serviceAccount:$SV_SA" --role=roles/storage.objectViewer --quiet >/dev/null 2>&1 \
  && echo "granted objectViewer on $DATA to $SV_SA" || echo "::warning::could not let $SV_SA read $DATA"
for member in "serviceAccount:$SV_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$SV_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $SV_SA to $member" || echo "::warning::could not let $member act as $SV_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$SV_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$SV_SA" > /tmp/strava-sa
else
  echo "::warning::Strava push identity is not ready; uploads will answer 'not available' until provisioning succeeds"
  echo "$RUNTIME" > /tmp/strava-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$SV_KEY" > /tmp/strava-key
# Client secret (repository secret STRAVA_CLIENT_SECRET): stored in Secret Manager, readable by the runtime account
# (callback) and the Strava account only. A new version is added only when the value changed.
gcloud services enable secretmanager.googleapis.com --quiet
if [[ -n "${STRAVA_CLIENT_SECRET:-}" ]]; then
  gcloud secrets describe strava-client-secret >/dev/null 2>&1 || \
    gcloud secrets create strava-client-secret --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create strava-client-secret"
  current=$(gcloud secrets versions access latest --secret=strava-client-secret 2>/dev/null || true)
  if [[ "$current" != "$STRAVA_CLIENT_SECRET" ]]; then
    printf '%s' "$STRAVA_CLIENT_SECRET" | gcloud secrets versions add strava-client-secret --data-file=- --quiet >/dev/null && echo "stored a new Strava client secret version" || echo "::warning::could not store the Strava client secret"
  fi
  unset current
  for member in "serviceAccount:$RUNTIME" "serviceAccount:$SV_SA"; do
    gcloud secrets add-iam-policy-binding strava-client-secret --member="$member" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 || echo "::warning::could not let $member read strava-client-secret"
  done
else
  echo "Strava client secret not set (repository secret STRAVA_CLIENT_SECRET); Strava stays unavailable"
fi

step "Xert: token key, push identity and client secret (docs/integrations/plans/xert.md)"
XERT_KEY=xert-token
gcloud kms keys describe "$XERT_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$XERT_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $XERT_KEY"
XERT_SA_NAME=krok-xert-push
XERT_SA="$XERT_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$XERT_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$XERT_SA_NAME" --display-name="KROK Xert push (only identity that can decrypt Xert tokens)" --quiet || \
  echo "::warning::could not create $XERT_SA"
xert_key_grant() {
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$XERT_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $XERT_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $XERT_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $XERT_KEY to $1"; return 0
}
xert_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
xert_key_grant "serviceAccount:$XERT_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$XERT_SA" "$role"; done
gcloud storage buckets add-iam-policy-binding "gs://$DATA" --member="serviceAccount:$XERT_SA" --role=roles/storage.objectViewer --quiet >/dev/null 2>&1 \
  && echo "granted objectViewer on $DATA to $XERT_SA" || echo "::warning::could not let $XERT_SA read $DATA"
for member in "serviceAccount:$XERT_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$XERT_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $XERT_SA to $member" || echo "::warning::could not let $member act as $XERT_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$XERT_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$XERT_SA" > /tmp/xert-sa
else
  echo "::warning::Xert push identity is not ready; Xert uploads will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/xert-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$XERT_KEY" > /tmp/xert-key
if [[ -n "${XERT_CLIENT_SECRET:-}" ]]; then
  gcloud secrets describe xert-client-secret >/dev/null 2>&1 || \
    gcloud secrets create xert-client-secret --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create xert-client-secret"
  current=$(gcloud secrets versions access latest --secret=xert-client-secret 2>/dev/null || true)
  if [[ "$current" != "$XERT_CLIENT_SECRET" ]]; then
    printf '%s' "$XERT_CLIENT_SECRET" | gcloud secrets versions add xert-client-secret --data-file=- --quiet >/dev/null && echo "stored a new Xert client secret version" || echo "::warning::could not store the Xert client secret"
  fi
  unset current
  for member in "serviceAccount:$RUNTIME" "serviceAccount:$XERT_SA"; do
    gcloud secrets add-iam-policy-binding xert-client-secret --member="$member" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 || echo "::warning::could not let $member read xert-client-secret"
  done
else
  echo "Xert client secret not set (repository secret XERT_CLIENT_SECRET); Xert stays unavailable"
fi

step "Ride with GPS: token key, push identity and client secret (docs/integrations/plans/ride-with-gps.md)"
RWGPS_KEY=rwgps-token
gcloud kms keys describe "$RWGPS_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$RWGPS_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $RWGPS_KEY"
RWGPS_SA_NAME=krok-rwgps-push
RWGPS_SA="$RWGPS_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$RWGPS_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$RWGPS_SA_NAME" --display-name="KROK Ride with GPS push (only identity that can decrypt Ride with GPS tokens)" --quiet || \
  echo "::warning::could not create $RWGPS_SA"
rwgps_key_grant() {
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$RWGPS_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $RWGPS_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $RWGPS_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $RWGPS_KEY to $1"; return 0
}
rwgps_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
rwgps_key_grant "serviceAccount:$RWGPS_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$RWGPS_SA" "$role"; done
gcloud storage buckets add-iam-policy-binding "gs://$DATA" --member="serviceAccount:$RWGPS_SA" --role=roles/storage.objectViewer --quiet >/dev/null 2>&1 \
  && echo "granted objectViewer on $DATA to $RWGPS_SA" || echo "::warning::could not let $RWGPS_SA read $DATA"
for member in "serviceAccount:$RWGPS_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$RWGPS_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $RWGPS_SA to $member" || echo "::warning::could not let $member act as $RWGPS_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$RWGPS_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$RWGPS_SA" > /tmp/rwgps-sa
else
  echo "::warning::Ride with GPS push identity is not ready; Ride with GPS uploads will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/rwgps-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$RWGPS_KEY" > /tmp/rwgps-key
if [[ -n "${RWGPS_CLIENT_SECRET:-}" ]]; then
  gcloud secrets describe rwgps-client-secret >/dev/null 2>&1 || \
    gcloud secrets create rwgps-client-secret --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create rwgps-client-secret"
  current=$(gcloud secrets versions access latest --secret=rwgps-client-secret 2>/dev/null || true)
  if [[ "$current" != "$RWGPS_CLIENT_SECRET" ]]; then
    printf '%s' "$RWGPS_CLIENT_SECRET" | gcloud secrets versions add rwgps-client-secret --data-file=- --quiet >/dev/null && echo "stored a new Ride with GPS client secret version" || echo "::warning::could not store the Ride with GPS client secret"
  fi
  unset current
  for member in "serviceAccount:$RUNTIME" "serviceAccount:$RWGPS_SA"; do
    gcloud secrets add-iam-policy-binding rwgps-client-secret --member="$member" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 || echo "::warning::could not let $member read rwgps-client-secret"
  done
else
  echo "Ride with GPS client secret not set (repository secret RWGPS_CLIENT_SECRET); Ride with GPS stays unavailable"
fi

step "Nolio: token key, push identity and client secret (docs/integrations/plans/nolio.md)"
NOLIO_KEY=nolio-token
gcloud kms keys describe "$NOLIO_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$NOLIO_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $NOLIO_KEY"
NOLIO_SA_NAME=krok-nolio-push
NOLIO_SA="$NOLIO_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$NOLIO_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$NOLIO_SA_NAME" --display-name="KROK Nolio push (only identity that can decrypt Nolio tokens)" --quiet || \
  echo "::warning::could not create $NOLIO_SA"
nolio_key_grant() {
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$NOLIO_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $NOLIO_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $NOLIO_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $NOLIO_KEY to $1"; return 0
}
nolio_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
nolio_key_grant "serviceAccount:$NOLIO_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$NOLIO_SA" "$role"; done
gcloud storage buckets add-iam-policy-binding "gs://$DATA" --member="serviceAccount:$NOLIO_SA" --role=roles/storage.objectViewer --quiet >/dev/null 2>&1 \
  && echo "granted objectViewer on $DATA to $NOLIO_SA" || echo "::warning::could not let $NOLIO_SA read $DATA"
for member in "serviceAccount:$NOLIO_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$NOLIO_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $NOLIO_SA to $member" || echo "::warning::could not let $member act as $NOLIO_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$NOLIO_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$NOLIO_SA" > /tmp/nolio-sa
else
  echo "::warning::Nolio push identity is not ready; Nolio uploads will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/nolio-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$NOLIO_KEY" > /tmp/nolio-key
if [[ -n "${NOLIO_CLIENT_SECRET:-}" ]]; then
  gcloud secrets describe nolio-client-secret >/dev/null 2>&1 || \
    gcloud secrets create nolio-client-secret --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create nolio-client-secret"
  current=$(gcloud secrets versions access latest --secret=nolio-client-secret 2>/dev/null || true)
  if [[ "$current" != "$NOLIO_CLIENT_SECRET" ]]; then
    printf '%s' "$NOLIO_CLIENT_SECRET" | gcloud secrets versions add nolio-client-secret --data-file=- --quiet >/dev/null && echo "stored a new Nolio client secret version" || echo "::warning::could not store the Nolio client secret"
  fi
  unset current
  for member in "serviceAccount:$RUNTIME" "serviceAccount:$NOLIO_SA"; do
    gcloud secrets add-iam-policy-binding nolio-client-secret --member="$member" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 || echo "::warning::could not let $member read nolio-client-secret"
  done
else
  echo "Nolio client secret not set (repository secret NOLIO_CLIENT_SECRET); Nolio stays unavailable"
fi

step "Train xHale: token key, push identity and client secret (docs/integrations/plans/xhale.md)"
XHALE_KEY=xhale-token
gcloud kms keys describe "$XHALE_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$XHALE_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $XHALE_KEY"
XHALE_SA_NAME=krok-xhale-push
XHALE_SA="$XHALE_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$XHALE_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$XHALE_SA_NAME" --display-name="KROK Train xHale push (only identity that can decrypt Train xHale tokens)" --quiet || \
  echo "::warning::could not create $XHALE_SA"
xhale_key_grant() {
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$XHALE_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $XHALE_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $XHALE_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $XHALE_KEY to $1"; return 0
}
xhale_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
xhale_key_grant "serviceAccount:$XHALE_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$XHALE_SA" "$role"; done
gcloud storage buckets add-iam-policy-binding "gs://$DATA" --member="serviceAccount:$XHALE_SA" --role=roles/storage.objectViewer --quiet >/dev/null 2>&1 \
  && echo "granted objectViewer on $DATA to $XHALE_SA" || echo "::warning::could not let $XHALE_SA read $DATA"
for member in "serviceAccount:$XHALE_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$XHALE_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $XHALE_SA to $member" || echo "::warning::could not let $member act as $XHALE_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$XHALE_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$XHALE_SA" > /tmp/xhale-sa
else
  echo "::warning::Train xHale push identity is not ready; Train xHale uploads will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/xhale-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$XHALE_KEY" > /tmp/xhale-key
if [[ -n "${XHALE_CLIENT_SECRET:-}" ]]; then
  gcloud secrets describe xhale-client-secret >/dev/null 2>&1 || \
    gcloud secrets create xhale-client-secret --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create xhale-client-secret"
  current=$(gcloud secrets versions access latest --secret=xhale-client-secret 2>/dev/null || true)
  if [[ "$current" != "$XHALE_CLIENT_SECRET" ]]; then
    printf '%s' "$XHALE_CLIENT_SECRET" | gcloud secrets versions add xhale-client-secret --data-file=- --quiet >/dev/null && echo "stored a new Train xHale client secret version" || echo "::warning::could not store the Train xHale client secret"
  fi
  unset current
  for member in "serviceAccount:$RUNTIME" "serviceAccount:$XHALE_SA"; do
    gcloud secrets add-iam-policy-binding xhale-client-secret --member="$member" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 || echo "::warning::could not let $member read xhale-client-secret"
  done
else
  echo "Train xHale client secret not set (repository secret XHALE_CLIENT_SECRET); Train xHale stays unavailable"
fi

step "Map My Tracks: token key, push identity and client secret (docs/integrations/plans/map-my-tracks.md)"
MMT_KEY=mmt-token
gcloud kms keys describe "$MMT_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$MMT_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $MMT_KEY"
MMT_SA_NAME=krok-mmt-push
MMT_SA="$MMT_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$MMT_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$MMT_SA_NAME" --display-name="KROK Map My Tracks push (only identity that can decrypt Map My Tracks tokens)" --quiet || \
  echo "::warning::could not create $MMT_SA"
mmt_key_grant() {
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$MMT_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $MMT_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $MMT_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $MMT_KEY to $1"; return 0
}
mmt_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
mmt_key_grant "serviceAccount:$MMT_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$MMT_SA" "$role"; done
gcloud storage buckets add-iam-policy-binding "gs://$DATA" --member="serviceAccount:$MMT_SA" --role=roles/storage.objectViewer --quiet >/dev/null 2>&1 \
  && echo "granted objectViewer on $DATA to $MMT_SA" || echo "::warning::could not let $MMT_SA read $DATA"
for member in "serviceAccount:$MMT_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$MMT_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $MMT_SA to $member" || echo "::warning::could not let $member act as $MMT_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$MMT_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$MMT_SA" > /tmp/mmt-sa
else
  echo "::warning::Map My Tracks push identity is not ready; Map My Tracks uploads will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/mmt-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$MMT_KEY" > /tmp/mmt-key
if [[ -n "${MMT_CLIENT_SECRET:-}" ]]; then
  gcloud secrets describe mmt-client-secret >/dev/null 2>&1 || \
    gcloud secrets create mmt-client-secret --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create mmt-client-secret"
  current=$(gcloud secrets versions access latest --secret=mmt-client-secret 2>/dev/null || true)
  if [[ "$current" != "$MMT_CLIENT_SECRET" ]]; then
    printf '%s' "$MMT_CLIENT_SECRET" | gcloud secrets versions add mmt-client-secret --data-file=- --quiet >/dev/null && echo "stored a new Map My Tracks client secret version" || echo "::warning::could not store the Map My Tracks client secret"
  fi
  unset current
  for member in "serviceAccount:$RUNTIME" "serviceAccount:$MMT_SA"; do
    gcloud secrets add-iam-policy-binding mmt-client-secret --member="$member" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 || echo "::warning::could not let $member read mmt-client-secret"
  done
else
  echo "Map My Tracks client secret not set (repository secret MMT_CLIENT_SECRET); Map My Tracks stays unavailable"
fi

step "MapMyFitness: token key, push identity and client secret (docs/integrations/plans/mapmyfitness.md)"
MMF_KEY=mmf-token
gcloud kms keys describe "$MMF_KEY" --keyring="$FS_RING" --location="$REGION" >/dev/null 2>&1 || \
  gcloud kms keys create "$MMF_KEY" --keyring="$FS_RING" --location="$REGION" --purpose=encryption \
    --rotation-period=90d --next-rotation-time="$(date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)" --quiet || echo "::warning::could not create key $MMF_KEY"
MMF_SA_NAME=krok-mmf-push
MMF_SA="$MMF_SA_NAME@$P.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$MMF_SA" >/dev/null 2>&1 || \
  gcloud iam service-accounts create "$MMF_SA_NAME" --display-name="KROK MapMyFitness push (only identity that can decrypt MapMyFitness tokens)" --quiet || \
  echo "::warning::could not create $MMF_SA"
mmf_key_grant() {
  for attempt in 1 2 3 4; do
    if gcloud kms keys add-iam-policy-binding "$MMF_KEY" --keyring="$FS_RING" --location="$REGION" --member="$1" --role="$2" --quiet >/dev/null 2>/tmp/iam.err; then echo "granted $2 on $MMF_KEY to $1"; return 0; fi
    echo "  waiting to grant $2 on $MMF_KEY to $1 (attempt $attempt): $(tail -1 /tmp/iam.err)"; sleep 15
  done
  echo "::warning::could not grant $2 on $MMF_KEY to $1"; return 0
}
mmf_key_grant "serviceAccount:$RUNTIME" roles/cloudkms.cryptoKeyEncrypter
mmf_key_grant "serviceAccount:$MMF_SA" roles/cloudkms.cryptoKeyEncrypterDecrypter
for role in roles/datastore.user roles/cloudtasks.enqueuer roles/run.invoker roles/logging.logWriter; do grant "serviceAccount:$MMF_SA" "$role"; done
gcloud storage buckets add-iam-policy-binding "gs://$DATA" --member="serviceAccount:$MMF_SA" --role=roles/storage.objectViewer --quiet >/dev/null 2>&1 \
  && echo "granted objectViewer on $DATA to $MMF_SA" || echo "::warning::could not let $MMF_SA read $DATA"
for member in "serviceAccount:$MMF_SA" "serviceAccount:$DEPLOYER"; do
  gcloud iam service-accounts add-iam-policy-binding "$MMF_SA" --member="$member" --role=roles/iam.serviceAccountUser --quiet >/dev/null 2>/tmp/iam.err \
    && echo "granted roles/iam.serviceAccountUser on $MMF_SA to $member" || echo "::warning::could not let $member act as $MMF_SA: $(tail -1 /tmp/iam.err)"
done
if gcloud iam service-accounts get-iam-policy "$MMF_SA" --format=json 2>/dev/null | grep -q "serviceAccount:$DEPLOYER"; then
  echo "$MMF_SA" > /tmp/mmf-sa
else
  echo "::warning::MapMyFitness push identity is not ready; MapMyFitness uploads will fail until provisioning succeeds"
  echo "$RUNTIME" > /tmp/mmf-sa
fi
echo "projects/$P/locations/$REGION/keyRings/$FS_RING/cryptoKeys/$MMF_KEY" > /tmp/mmf-key
if [[ -n "${MMF_CLIENT_SECRET:-}" ]]; then
  gcloud secrets describe mmf-client-secret >/dev/null 2>&1 || \
    gcloud secrets create mmf-client-secret --replication-policy=user-managed --locations="$REGION" --quiet >/dev/null || echo "::warning::could not create mmf-client-secret"
  current=$(gcloud secrets versions access latest --secret=mmf-client-secret 2>/dev/null || true)
  if [[ "$current" != "$MMF_CLIENT_SECRET" ]]; then
    printf '%s' "$MMF_CLIENT_SECRET" | gcloud secrets versions add mmf-client-secret --data-file=- --quiet >/dev/null && echo "stored a new MapMyFitness client secret version" || echo "::warning::could not store the MapMyFitness client secret"
  fi
  unset current
  for member in "serviceAccount:$RUNTIME" "serviceAccount:$MMF_SA"; do
    gcloud secrets add-iam-policy-binding mmf-client-secret --member="$member" --role=roles/secretmanager.secretAccessor --quiet >/dev/null 2>&1 || echo "::warning::could not let $member read mmf-client-secret"
  done
else
  echo "MapMyFitness client secret not set (repository secret MMF_CLIENT_SECRET); MapMyFitness stays unavailable"
fi

step "Anonymous sign-in"
cfg=$(api PATCH "https://identitytoolkit.googleapis.com/admin/v2/projects/$P/config?updateMask=signIn.anonymous.enabled" '{"signIn":{"anonymous":{"enabled":true}}}')
if ! echo "$cfg" | grep -q '"anonymous"'; then
  echo "Initializing Firebase Authentication"
  api POST "https://identitytoolkit.googleapis.com/v2/projects/$P/identityPlatform:initializeAuth" '{}' >/dev/null || true
  cfg=$(api PATCH "https://identitytoolkit.googleapis.com/admin/v2/projects/$P/config?updateMask=signIn.anonymous.enabled" '{"signIn":{"anonymous":{"enabled":true}}}')
  echo "$cfg" | grep -q '"anonymous"' || fail "Could not enable anonymous sign-in: $cfg"
fi

step "iOS app registration"
: "${BUNDLE_ID:?BUNDLE_ID secret missing}"
APP_ID=$(api GET "$FB/iosApps" | python3 -c "import json,sys; d=json.load(sys.stdin); print(next((a['appId'] for a in d.get('apps',[]) if a.get('bundleId')==sys.argv[1]),''))" "$BUNDLE_ID")
if [[ -z "$APP_ID" ]]; then
  api POST "$FB/iosApps" "{\"bundleId\":\"$BUNDLE_ID\",\"displayName\":\"Health Sync\",\"teamId\":\"${APPLE_TEAM_ID:-}\"}" >/dev/null
  sleep 20
  APP_ID=$(api GET "$FB/iosApps" | python3 -c "import json,sys; d=json.load(sys.stdin); print(next((a['appId'] for a in d.get('apps',[]) if a.get('bundleId')==sys.argv[1]),''))" "$BUNDLE_ID")
fi
[[ -n "$APP_ID" ]] || fail "iOS app registration failed"
echo "iOS app: $APP_ID"
[[ -n "${APPLE_TEAM_ID:-}" ]] && api PATCH "$FB/iosApps/$APP_ID?updateMask=teamId" "{\"teamId\":\"$APPLE_TEAM_ID\"}" >/dev/null

step "App Check (App Attest; enforcement stays off until the soak test passes)"
api PATCH "https://firebaseappcheck.googleapis.com/v1/projects/$P/apps/$APP_ID/appAttestConfig?updateMask=tokenTtl" '{"tokenTtl":"3600s"}' >/dev/null || true

step "Keep secret links out of request logs"
FILTER='resource.type="cloud_run_revision" AND (httpRequest.requestUrl:"/mcp/" OR httpRequest.requestUrl:"/analytics-mcp/")'
gcloud logging sinks update _Default --remove-exclusions=mcp-links --quiet >/dev/null 2>&1 || true
gcloud logging sinks update _Default --add-exclusion=name=mcp-links,filter="$FILTER" --quiet >/dev/null

step "Alert email channel"
: "${ALERT_EMAIL:?ALERT_EMAIL secret missing}"
CHANNEL=$(gcloud beta monitoring channels list --filter="labels.email_address=\"$ALERT_EMAIL\"" --format='value(name)' | head -1)
if [[ -z "$CHANNEL" ]]; then
  CHANNEL=$(gcloud beta monitoring channels create --display-name="Health Sync alerts" --type=email --channel-labels=email_address="$ALERT_EMAIL" --format='value(name)')
fi
echo "$CHANNEL" > /tmp/alert-channel

echo; echo "Provisioning complete for $P"
