import { probeBatch, validateProbe, DiagnosticProbeError } from './diagnostics/probe.js';
import { createHash } from 'node:crypto';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { getFunctions } from 'firebase-admin/functions';
import { getStorage } from 'firebase-admin/storage';
import { setGlobalOptions } from 'firebase-functions/v2';
import { flushReadCounts, installReadCounter } from './readcount.js';
import { defineBoolean, defineString } from 'firebase-functions/params';
import { HttpsError, onCall, onRequest, type CallableRequest } from 'firebase-functions/v2/https';
import { onObjectFinalized } from 'firebase-functions/v2/storage';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { addFeedbackEmail as addUserFeedbackEmail, sendFeedback as sendUserFeedback, snoozeTopUserAsk, topUserAsk } from './feedback/feedback.js';
import { buildInsightsProfileFor, buildInsightsProfiles as buildProfiles } from './insights/profile.js';
import { consentThenQueue } from './insights/on-consent.js';
import { fcmSender, sendSilentWake, setPushSettings as savePushSettings, syncStoppedAlerts as sendSyncAlerts } from './push/push.js';
import { onTaskDispatched } from 'firebase-functions/v2/tasks';
import { REGION, LIMITS, RETIRED_TYPES, isReviewerUid, type Provider } from './config.js';
import { FirestoreMeta, GcsBlobs } from './store/firestore.js';
import { FirestoreTokens } from './auth/tokens.js';
import { ingestObject } from './ingest/ingest.js';
import { compactType, finishReconcile } from './jobs/maintenance.js';
import { handleMcp } from './mcp/server.js';
import { FirestoreWatchStore, phoneQueue, phoneReport, watchStatus, type WatchDeps } from './watch/queue.js';
import * as account from './account.js';
import { AccountError, beginDeletion, parseProvider, purgeRetiredType, purgeUserData, stripRetiredCategories, sweepDeletions } from './account.js';
import { log } from './log.js';
import { KrokOAuth } from './auth/oauth.js';
import { FirestoreOAuthStore } from './auth/oauth-store.js';
import { createOAuthRouter } from './auth/oauth-router.js';
import { DemandStore, createDemandRouter } from './demand/demand.js';
import { AnalyticsEventError, recordProductEvent as recordAnalyticsEvent } from './analytics/events.js';
import { ALERT_CHECKS, rebuildAnalyticsRollups, rollupWindowDays } from './analytics/rollup.js';
import { handleAnalyticsMcp } from './analytics/mcp.js';
import { releasePendingRestores } from './analytics/archive.js';
import { buildWorkoutAreas } from './insights/areas.js';
import { RestBigQuery } from './costs/bigquery.js';
import { rebuildCostRollups } from './costs/rollup.js';
import { FinalSurgeClient } from './finalsurge/client.js';
import { KmsCrypter } from './finalsurge/crypto.js';
import { FirestorePlanStore } from './finalsurge/store.js';
import { connectFinalSurge as connectFS, disconnectFinalSurge as disconnectFS, finalSurgeOfferedTo, finalSurgeStatus, setFinalSurgeSharing as setFSSharing } from './finalsurge/connect.js';
import { syncUser } from './finalsurge/sync.js';
import { IntervalsClient } from './intervals/client.js';
import { FirestoreIntervalsStore } from './intervals/store.js';
import { disconnectIntervals as disconnectICU, intervalsBeforeDelete, intervalsCallback as handleIntervalsCallback, intervalsConnectResult as icuConnectResult, intervalsOfferedTo, intervalsStatus, setIntervalsSettings as setICUSettings, setIntervalsWellness as setICUWellness, startIntervalsConnect as startICU } from './intervals/connect.js';
import { relayIntervalsUpload } from './intervals/upload.js';
import { syncIntervalsWellness, type DailyMetricRow } from './intervals/wellness.js';
import { revokeIntervalsToken, revokeIntervalsUser, syncIntervalsUser } from './intervals/sync.js';
import { dailyMaps } from './query/health.js';
import { withDuck } from './query/duck.js';
import { PolarClient } from './polar/client.js';
import { FirestorePolarStore } from './polar/store.js';
import { disconnectPolar as disconnectPL, handlePolarWebhook, polarCallback as handlePolarCallback, polarConnectResult as plConnectResult, polarOfferedTo, polarStatus, startPolarConnect as startPL } from './polar/connect.js';
import { revokePolarTokens, revokePolarUser, syncPolarUser } from './polar/sync.js';
import { Concept2Client } from './concept2/client.js';
import { FirestoreConcept2Store } from './concept2/store.js';
import { concept2Callback as handleConcept2Callback, concept2ConnectResult as c2ConnectResult, concept2OfferedTo, concept2Status, disconnectConcept2 as disconnectC2, startConcept2Connect as startC2 } from './concept2/connect.js';
import { syncConcept2User } from './concept2/sync.js';
import { LyftaClient } from './lyfta/client.js';
import { FirestoreLyftaStore } from './lyfta/store.js';
import { disconnectLyfta as disconnectLY, lyftaBeforeDelete, lyftaCallback as handleLyftaCallback, lyftaConnectResult as lyConnectResult, lyftaOfferedTo, lyftaStatus, startLyftaConnect as startLY } from './lyfta/connect.js';
import { revokeLyftaToken, syncLyftaUser } from './lyfta/sync.js';
import { purgeProvider } from './sources/store.js';
import { WithingsClient } from './withings/client.js';
import { FirestoreWithingsStore } from './withings/store.js';
import { disconnectWithings as disconnectWT, startWithingsConnect as startWT, withingsBeforeDelete, withingsCallback as handleWithingsCallback, withingsConnectResult as wtConnectResult, withingsOfferedTo, withingsStatus } from './withings/connect.js';
import { revokeWithingsToken, revokeWithingsUser, syncWithingsUser } from './withings/sync.js';
import { GoogleHealthClient } from './googlehealth/client.js';
import { FirestoreGoogleHealthStore } from './googlehealth/store.js';
import { disconnectGoogleHealth as disconnectGH, googleHealthBeforeDelete, googleHealthCallback as handleGoogleHealthCallback, googleHealthConnectResult as ghConnectResult, googleHealthOfferedTo, googleHealthStatus, startGoogleHealthConnect as startGH } from './googlehealth/connect.js';
import { revokeGoogleHealthToken, syncGoogleHealthUser } from './googlehealth/sync.js';
import { AirthingsClient } from './airthings/client.js';
import { FirestoreAirthingsStore } from './airthings/store.js';
import { airthingsBeforeDelete, airthingsOfferedTo, airthingsStatus, connectAirthings as connectAT, disconnectAirthings as disconnectAT } from './airthings/connect.js';
import { syncAirthingsUser } from './airthings/sync.js';
import { WahooClient } from './wahoo/client.js';
import { FirestoreWahooStore } from './wahoo/store.js';
import { disconnectWahoo as disconnectWH, startWahooConnect as startWH, wahooBeforeDelete, wahooCallback as handleWahooCallback, wahooConnectResult as whConnectResult, wahooOfferedTo, wahooStatus } from './wahoo/connect.js';
import { handleWahooWebhook, revokeWahooToken, revokeWahooUser, syncWahooUser } from './wahoo/sync.js';
import { SuuntoClient } from './suunto/client.js';
import { FirestoreSuuntoStore } from './suunto/store.js';
import { disconnectSuunto as disconnectSU, handleSuuntoWebhook, startSuuntoConnect as startSU, suuntoBeforeDelete, suuntoCallback as handleSuuntoCallback, suuntoConnectResult as suConnectResult, suuntoOfferedTo, suuntoStatus } from './suunto/connect.js';
import { revokeSuuntoToken, revokeSuuntoUser, syncSuuntoUser } from './suunto/sync.js';
import { FirestoreGarminStore } from './garmin/store.js';
import { disconnectGarmin as disconnectGMN, finishGarminImport as finishGMN, garminBeforeDelete, garminExportOfferedTo, garminStatus, startGarminImport as startGMN, uploadGarminExportBatch as uploadGMN } from './garmin/connect.js';
import { createXertClient } from './xert/client.js';
import { createFirestoreXertStore } from './xert/store.js';
import { disconnectXert as disconnectXT, getXertConnectResult, handleXertCallback, runXertRevoke, setXertSendSettings, startXertConnect, xertOfferedTo, xertStatus } from './xert/connect.js';
import { relayXertUpload } from './xert/upload.js';
import { createRwgpsClient } from './rwgps/client.js';
import { createFirestoreRwgpsStore } from './rwgps/store.js';
import { disconnectRwgps as disconnectRG, getRwgpsConnectResult, handleRwgpsCallback, runRwgpsRevoke, rwgpsOfferedTo, rwgpsStatus, setRwgpsSendSettings, startRwgpsConnect } from './rwgps/connect.js';
import { relayRwgpsUpload } from './rwgps/upload.js';
import { createNolioClient } from './nolio/client.js';
import { createFirestoreNolioStore } from './nolio/store.js';
import { disconnectNolio as disconnectNL, getNolioConnectResult, handleNolioCallback, nolioOfferedTo, nolioStatus, runNolioRevoke, setNolioSendSettings, startNolioConnect, type NolioConnectDeps } from './nolio/connect.js';
import { relayNolioUpload } from './nolio/upload.js';
import { createXhaleClient } from './xhale/client.js';
import { createFirestoreXhaleStore } from './xhale/store.js';
import { disconnectXhale as disconnectXH, getXhaleConnectResult, handleXhaleCallback, runXhaleRevoke, setXhaleSendSettings, startXhaleConnect, xhaleOfferedTo, xhaleStatus, type XhaleConnectDeps } from './xhale/connect.js';
import { relayXhaleUpload } from './xhale/upload.js';
import { createMmtClient } from './mmt/client.js';
import { createFirestoreMmtStore } from './mmt/store.js';
import { disconnectMmt as disconnectMMT, getMmtConnectResult, handleMmtCallback, mmtOfferedTo, mmtStatus, runMmtRevoke, setMmtSendSettings, startMmtConnect, type MmtConnectDeps } from './mmt/connect.js';
import { relayMmtUpload } from './mmt/upload.js';
import { createMmfClient } from './mmf/client.js';
import { createFirestoreMmfStore } from './mmf/store.js';
import { disconnectMmf as disconnectMMF, getMmfConnectResult, handleMmfCallback, mmfOfferedTo, mmfStatus, runMmfRevoke, setMmfSendSettings, startMmfConnect, type MmfConnectDeps } from './mmf/connect.js';
import { relayMmfUpload } from './mmf/upload.js';
import { StravaClient } from './strava/client.js';
import { disconnectStrava as disconnectSV, handleStravaCallback, revokeStrava, setStravaSettings as setSVSettings, startStravaConnect, stravaOfferedTo, stravaStatus } from './strava/connect.js';
import { answerValidation, handleDeauth, readDeauthEvent } from './strava/deauth.js';
import { SyncedWorkoutLookup } from './strava/lookup.js';
import { readStravaSecret } from './strava/secret.js';
import { FirestoreStravaStore } from './strava/store.js';
import { cleanUpDeliveries, pollUpload, POLL_BACKOFF_S, relayUpload } from './strava/upload.js';
import type { UserDoc } from './store/types.js';

// Values written to functions/.env by the deploy workflow (see scripts/tasks/deploy.sh).
const INCOMING_BUCKET = defineString('INCOMING_BUCKET');
const DATA_BUCKET = defineString('DATA_BUCKET');
const PUBLIC_BASE_URL = defineString('PUBLIC_BASE_URL');
const OAUTH_BASE_URL = defineString('OAUTH_BASE_URL', { default: 'https://krok-1d60a.firebaseapp.com' });
const RUNTIME_SA = defineString('RUNTIME_SA');
const ENFORCE_APP_CHECK = defineBoolean('ENFORCE_APP_CHECK', { default: false });
/** Kill switch for "Help us build a better KROK" (consent screen, profiles, owner profile tools). Off until legal sign-off. */
const INSIGHTS_ENABLED = defineBoolean('INSIGHTS_ENABLED', { default: false });
/** Kill switch for server-sent notifications (sync alerts, feature news). Off until the APNs key is in Firebase. */
/** Test accounts that see the insights screen while INSIGHTS_ENABLED is off (comma-separated labels). */
const INSIGHTS_TESTERS = defineString('INSIGHTS_TESTERS', { default: '' });
const insightsOffered = (uid: string) => account.insightsOfferedTo(uid, INSIGHTS_ENABLED.value(), INSIGHTS_TESTERS.value());
const PUSH_ENABLED = defineBoolean('PUSH_ENABLED', { default: false });
/**
 * The Connections screen and new home (docs/integrations/connections-hub.md). Switches screens only: no connection or sync
 * depends on it. Off for everyone until CONNECTIONS_ENABLED; the listed test accounts (labels) see it before.
 */
const CONNECTIONS_ENABLED = defineBoolean('CONNECTIONS_ENABLED', { default: false });
const CONNECTIONS_TESTERS = defineString('CONNECTIONS_TESTERS', { default: '' });
const connectionsOffered = (uid: string) => account.featureOfferedTo(uid, CONNECTIONS_ENABLED.value(), CONNECTIONS_TESTERS.value());
/** On-device workout file export (FIT/GPX/CSV) and write-only iOS Calendar (docs/integrations/plans/export-files-cloud-calendar.md). */
const EXPORT_ENABLED = defineBoolean('EXPORT_ENABLED', { default: false });
const EXPORT_TESTERS = defineString('EXPORT_TESTERS', { default: '' });
const exportOffered = (uid: string) => account.featureOfferedTo(uid, EXPORT_ENABLED.value(), EXPORT_TESTERS.value());
/**
 * Planned workouts to the Apple Watch (docs/integrations/plans/apple-watch-workouts.md): the assistant's tools that put a
 * planned workout on the user's Watch. Off for everyone until WATCH_WORKOUTS_ENABLED (the owner turns it on together with
 * the consent, terms and listing changes); listed test accounts get the tools before. Off also stops the phone's queue.
 */
const WATCH_WORKOUTS_ENABLED = defineBoolean('WATCH_WORKOUTS_ENABLED', { default: false });
const WATCH_WORKOUTS_TESTERS = defineString('WATCH_WORKOUTS_TESTERS', { default: '' });
const watchOffered = (uid: string) => account.featureOfferedTo(uid, WATCH_WORKOUTS_ENABLED.value(), WATCH_WORKOUTS_TESTERS.value());
/**
 * Final Surge planned workouts (docs/FINAL_SURGE.md). Off for everyone until FINAL_SURGE_ENABLED; the listed test accounts
 * (labels, as for INSIGHTS_TESTERS) see it before. FINAL_SURGE_KMS_KEY encrypts the login; FINAL_SURGE_SA is the only
 * identity allowed to decrypt it, and only the sync task runs as it.
 */
const FINAL_SURGE_ENABLED = defineBoolean('FINAL_SURGE_ENABLED', { default: false });
const FINAL_SURGE_TESTERS = defineString('FINAL_SURGE_TESTERS', { default: '' });
const FINAL_SURGE_KMS_KEY = defineString('FINAL_SURGE_KMS_KEY', { default: '' });
const FINAL_SURGE_SA = defineString('FINAL_SURGE_SA');
const finalSurgeOffered = (uid: string) => finalSurgeOfferedTo(uid, FINAL_SURGE_ENABLED.value(), FINAL_SURGE_TESTERS.value());
/**
 * Intervals.icu planned workouts (docs/INTERVALS.md), official OAuth. Off for everyone until INTERVALS_ENABLED; the listed
 * test accounts see it before. INTERVALS_KMS_KEY encrypts access tokens; INTERVALS_SA is the only identity allowed to
 * decrypt them. The client secret is read at run time from Secret Manager (intervals-client-secret), never from env.
 */
const INTERVALS_ENABLED = defineBoolean('INTERVALS_ENABLED', { default: false });
const INTERVALS_TESTERS = defineString('INTERVALS_TESTERS', { default: '' });
const INTERVALS_KMS_KEY = defineString('INTERVALS_KMS_KEY', { default: '' });
const INTERVALS_SA = defineString('INTERVALS_SA');
const INTERVALS_CLIENT_ID = defineString('INTERVALS_CLIENT_ID', { default: '' });
const INTERVALS_REDIRECT_URI = defineString('INTERVALS_REDIRECT_URI', { default: 'https://krok-1d60a.web.app/connect/intervals/callback' });
const intervalsOffered = (uid: string) => intervalsOfferedTo(uid, INTERVALS_ENABLED.value(), INTERVALS_TESTERS.value());
/** Daily wellness export to coach platforms (docs/integrations/plans/wellness-to-coach-platforms.md). Off by default. */
const WELLNESS_EXPORT_ENABLED = defineBoolean('WELLNESS_EXPORT_ENABLED', { default: false });
const WELLNESS_EXPORT_TESTERS = defineString('WELLNESS_EXPORT_TESTERS', { default: '' });
const wellnessExportOffered = (uid: string) => intervalsOfferedTo(uid, WELLNESS_EXPORT_ENABLED.value(), WELLNESS_EXPORT_TESTERS.value());
/**
 * Polar AccessLink data-in (docs/integrations/plans/polar.md), both v4 (Full history) and v3 (Live sync).
 * Off for everyone until POLAR_ENABLED; listed test accounts see it before. POLAR_KMS_KEY encrypts tokens;
 * POLAR_SA is the only identity allowed to decrypt them. Client & webhook secrets live in Secret Manager.
 */
const POLAR_ENABLED = defineBoolean('POLAR_ENABLED', { default: false });
const POLAR_TESTERS = defineString('POLAR_TESTERS', { default: '' });
const POLAR_KMS_KEY = defineString('POLAR_KMS_KEY', { default: '' });
const POLAR_SA = defineString('POLAR_SA');
const POLAR_CLIENT_ID = defineString('POLAR_CLIENT_ID', { default: '' });
const POLAR_V3_CLIENT_ID = defineString('POLAR_V3_CLIENT_ID', { default: '' });
const POLAR_REDIRECT_URI = defineString('POLAR_REDIRECT_URI', { default: 'https://krok-1d60a.web.app/connect/polar/callback' });
const polarOffered = (uid: string) => polarOfferedTo(uid, POLAR_ENABLED.value(), POLAR_TESTERS.value());
/**
 * Concept2 Logbook workouts (docs/integrations/plans/concept2.md), official OAuth (read-only, scope results:read).
 * Off for everyone until CONCEPT2_ENABLED; listed test accounts see it before. CONCEPT2_KMS_KEY encrypts tokens;
 * CONCEPT2_SA is the only identity allowed to decrypt them. Client secret is read from Secret Manager (concept2-client-secret).
 */
const CONCEPT2_ENABLED = defineBoolean('CONCEPT2_ENABLED', { default: false });
const CONCEPT2_TESTERS = defineString('CONCEPT2_TESTERS', { default: '' });
const CONCEPT2_KMS_KEY = defineString('CONCEPT2_KMS_KEY', { default: '' });
const CONCEPT2_SA = defineString('CONCEPT2_SA');
const CONCEPT2_CLIENT_ID = defineString('CONCEPT2_CLIENT_ID', { default: '' });
const CONCEPT2_REDIRECT_URI = defineString('CONCEPT2_REDIRECT_URI', { default: 'https://krok-1d60a.web.app/connect/concept2/callback' });
const concept2Offered = (uid: string) => concept2OfferedTo(uid, CONCEPT2_ENABLED.value(), CONCEPT2_TESTERS.value());
/**
 * Lyfta strength workouts and sets (docs/integrations/plans/lyfta.md), official OAuth 2.0 + PKCE.
 * Off for everyone until LYFTA_ENABLED; the listed test accounts see it before. LYFTA_KMS_KEY encrypts tokens;
 * LYFTA_SA is the only identity allowed to decrypt them. Client secret is optional (public PKCE or Secret Manager).
 */
const LYFTA_ENABLED = defineBoolean('LYFTA_ENABLED', { default: false });
const LYFTA_TESTERS = defineString('LYFTA_TESTERS', { default: '' });
const LYFTA_KMS_KEY = defineString('LYFTA_KMS_KEY', { default: '' });
const LYFTA_SA = defineString('LYFTA_SA');
const LYFTA_CLIENT_ID = defineString('LYFTA_CLIENT_ID', { default: '' });
const LYFTA_REDIRECT_URI = defineString('LYFTA_REDIRECT_URI', { default: 'https://krok-1d60a.web.app/connect/lyfta/callback' });
const lyftaOffered = (uid: string) => lyftaOfferedTo(uid, LYFTA_ENABLED.value(), LYFTA_TESTERS.value());
/**
 * Withings body composition, sleep, activity and workouts (docs/integrations/plans/withings.md), official OAuth
 * (read-only, scopes user.metrics,user.activity,user.sleepevents). Off for everyone until WITHINGS_ENABLED (must stay
 * off until Withings gives written agreement for AI use under its Oct 2026 API Terms §11.2).
 */
const WITHINGS_ENABLED = defineBoolean('WITHINGS_ENABLED', { default: false });
const WITHINGS_TESTERS = defineString('WITHINGS_TESTERS', { default: '' });
const WITHINGS_KMS_KEY = defineString('WITHINGS_KMS_KEY', { default: '' });
const WITHINGS_SA = defineString('WITHINGS_SA');
const WITHINGS_CLIENT_ID = defineString('WITHINGS_CLIENT_ID', { default: '' });
const WITHINGS_REDIRECT_URI = defineString('WITHINGS_REDIRECT_URI', { default: 'https://krok-1d60a.web.app/connect/withings/callback' });
const withingsOffered = (uid: string) => withingsOfferedTo(uid, WITHINGS_ENABLED.value(), WITHINGS_TESTERS.value());
/**
 * Google Health (Fitbit, Pixel Watch) exercise, sleep and daily values (docs/integrations/plans/google-health.md),
 * Google OAuth + PKCE with three read-only scopes. Off for everyone until GOOGLE_HEALTH_ENABLED (must stay off until
 * Google's verification, including the Limited Use review of sending data to the user's AI assistant, has passed).
 */
const GOOGLE_HEALTH_ENABLED = defineBoolean('GOOGLE_HEALTH_ENABLED', { default: false });
const GOOGLE_HEALTH_TESTERS = defineString('GOOGLE_HEALTH_TESTERS', { default: '' });
const GOOGLE_HEALTH_KMS_KEY = defineString('GOOGLE_HEALTH_KMS_KEY', { default: '' });
const GOOGLE_HEALTH_SA = defineString('GOOGLE_HEALTH_SA');
const GOOGLE_HEALTH_CLIENT_ID = defineString('GOOGLE_HEALTH_CLIENT_ID', { default: '' });
const GOOGLE_HEALTH_REDIRECT_URI = defineString('GOOGLE_HEALTH_REDIRECT_URI', { default: 'https://krok-1d60a.web.app/connect/googlehealth/callback' });
const googleHealthOffered = (uid: string) => googleHealthOfferedTo(uid, GOOGLE_HEALTH_ENABLED.value(), GOOGLE_HEALTH_TESTERS.value());
/**
 * Airthings indoor-air readings (docs/integrations/plans/airthings.md): the user pastes the Client ID and Secret of their
 * own Airthings API client. Off for everyone until AIRTHINGS_ENABLED, which must stay off until Airthings has said in
 * writing that a service like KROK may use its consumer API (it is "for personal use only").
 */
const AIRTHINGS_ENABLED = defineBoolean('AIRTHINGS_ENABLED', { default: false });
const AIRTHINGS_TESTERS = defineString('AIRTHINGS_TESTERS', { default: '' });
const AIRTHINGS_KMS_KEY = defineString('AIRTHINGS_KMS_KEY', { default: '' });
const AIRTHINGS_SA = defineString('AIRTHINGS_SA');
const airthingsOffered = (uid: string) => airthingsOfferedTo(uid, AIRTHINGS_ENABLED.value(), AIRTHINGS_TESTERS.value());
/**
 * Wahoo Cloud API workouts and power zones (docs/integrations/plans/wahoo.md), official OAuth 2.0
 * (read-only scopes: user_read workouts_read power_zones_read offline_data). Off for everyone until WAHOO_ENABLED;
 * listed test accounts see it before. WAHOO_KMS_KEY encrypts tokens; WAHOO_SA is the only identity that decrypts them.
 */
const WAHOO_ENABLED = defineBoolean('WAHOO_ENABLED', { default: false });
const WAHOO_TESTERS = defineString('WAHOO_TESTERS', { default: '' });
const WAHOO_KMS_KEY = defineString('WAHOO_KMS_KEY', { default: '' });
const WAHOO_SA = defineString('WAHOO_SA');
const WAHOO_CLIENT_ID = defineString('WAHOO_CLIENT_ID', { default: '' });
const WAHOO_REDIRECT_URI = defineString('WAHOO_REDIRECT_URI', { default: 'https://krok-1d60a.web.app/connect/wahoo/callback' });
const wahooOffered = (uid: string) => wahooOfferedTo(uid, WAHOO_ENABLED.value(), WAHOO_TESTERS.value());
/**
 * Suunto Cloud API workouts, FIT laps, sleep, recovery and daily steps/energy (docs/integrations/plans/suunto.md).
 * Off for everyone until SUUNTO_ENABLED (waits on 2ndOp Inc partner approval); listed test accounts see it before.
 */
const SUUNTO_ENABLED = defineBoolean('SUUNTO_ENABLED', { default: false });
const SUUNTO_TESTERS = defineString('SUUNTO_TESTERS', { default: '' });
const SUUNTO_KMS_KEY = defineString('SUUNTO_KMS_KEY', { default: '' });
const SUUNTO_SA = defineString('SUUNTO_SA');
const SUUNTO_CLIENT_ID = defineString('SUUNTO_CLIENT_ID', { default: '' });
const SUUNTO_REDIRECT_URI = defineString('SUUNTO_REDIRECT_URI', { default: 'https://krok-1d60a.web.app/connect/suunto/callback' });
const suuntoOffered = (uid: string) => suuntoOfferedTo(uid, SUUNTO_ENABLED.value(), SUUNTO_TESTERS.value());
/** Garmin Connect GDPR export-ZIP on-device importer (docs/integrations/plans/garmin-export-zip.md). */
const GARMIN_EXPORT_ENABLED = defineBoolean('GARMIN_EXPORT_ENABLED', { default: false });
const GARMIN_EXPORT_TESTERS = defineString('GARMIN_EXPORT_TESTERS', { default: '' });
const garminExportOffered = (uid: string) => garminExportOfferedTo(uid, GARMIN_EXPORT_ENABLED.value(), GARMIN_EXPORT_TESTERS.value());
/** Xert push destination (docs/integrations/plans/xert.md), official OAuth 2.0 (scope activities:write). */
const XERT_ENABLED = defineBoolean('XERT_ENABLED', { default: false });
const XERT_TESTERS = defineString('XERT_TESTERS', { default: '' });
const XERT_KMS_KEY = defineString('XERT_KMS_KEY', { default: '' });
const XERT_SA = defineString('XERT_SA');
const XERT_CLIENT_ID = defineString('XERT_CLIENT_ID', { default: '' });
const XERT_REDIRECT_URI = defineString('XERT_REDIRECT_URI', { default: 'https://krok-1d60a.web.app/connect/xert/callback' });
const xertOffered = (uid: string) => xertOfferedTo(uid, XERT_ENABLED.value(), XERT_TESTERS.value());
/** Ride with GPS push destination (docs/integrations/plans/ride-with-gps.md), official OAuth 2.0 (API v1). */
const RWGPS_ENABLED = defineBoolean('RWGPS_ENABLED', { default: false });
const RWGPS_TESTERS = defineString('RWGPS_TESTERS', { default: '' });
const RWGPS_KMS_KEY = defineString('RWGPS_KMS_KEY', { default: '' });
const RWGPS_SA = defineString('RWGPS_SA');
const RWGPS_CLIENT_ID = defineString('RWGPS_CLIENT_ID', { default: '' });
const RWGPS_REDIRECT_URI = defineString('RWGPS_REDIRECT_URI', { default: 'https://krok-1d60a.web.app/connect/rwgps/callback' });
const rwgpsOffered = (uid: string) => rwgpsOfferedTo(uid, RWGPS_ENABLED.value(), RWGPS_TESTERS.value());
/** Nolio push destination (docs/integrations/plans/nolio.md), official OAuth 2.0 + PKCE (API v2). */
const NOLIO_ENABLED = defineBoolean('NOLIO_ENABLED', { default: false });
const NOLIO_TESTERS = defineString('NOLIO_TESTERS', { default: '' });
const NOLIO_KMS_KEY = defineString('NOLIO_KMS_KEY', { default: '' });
const NOLIO_SA = defineString('NOLIO_SA');
const NOLIO_CLIENT_ID = defineString('NOLIO_CLIENT_ID', { default: '' });
const NOLIO_REDIRECT_URI = defineString('NOLIO_REDIRECT_URI', { default: 'https://krok-1d60a.web.app/connect/nolio/callback' });
const nolioOffered = (uid: string) => nolioOfferedTo(uid, NOLIO_ENABLED.value(), NOLIO_TESTERS.value());
/** Train xHale push destination (docs/integrations/plans/xhale.md), official OAuth 2.0. */
const XHALE_ENABLED = defineBoolean('XHALE_ENABLED', { default: false });
const XHALE_TESTERS = defineString('XHALE_TESTERS', { default: '' });
const XHALE_KMS_KEY = defineString('XHALE_KMS_KEY', { default: '' });
const XHALE_SA = defineString('XHALE_SA');
const XHALE_CLIENT_ID = defineString('XHALE_CLIENT_ID', { default: '' });
const XHALE_REDIRECT_URI = defineString('XHALE_REDIRECT_URI', { default: 'https://krok-1d60a.web.app/connect/xhale/callback' });
const xhaleOffered = (uid: string) => xhaleOfferedTo(uid, XHALE_ENABLED.value(), XHALE_TESTERS.value());
/** Map My Tracks push destination (docs/integrations/plans/map-my-tracks.md), official OAuth 2.0 (API v3). */
const MMT_ENABLED = defineBoolean('MMT_ENABLED', { default: false });
const MMT_TESTERS = defineString('MMT_TESTERS', { default: '' });
const MMT_KMS_KEY = defineString('MMT_KMS_KEY', { default: '' });
const MMT_SA = defineString('MMT_SA');
const MMT_CLIENT_ID = defineString('MMT_CLIENT_ID', { default: '' });
const MMT_REDIRECT_URI = defineString('MMT_REDIRECT_URI', { default: 'https://krok-1d60a.web.app/connect/mapmytracks/callback' });
const mmtOffered = (uid: string) => mmtOfferedTo(uid, MMT_ENABLED.value(), MMT_TESTERS.value());
/** MapMyFitness push destination (docs/integrations/plans/mapmyfitness.md), official OAuth 2.0 (API v7.1). */
const MMF_ENABLED = defineBoolean('MMF_ENABLED', { default: false });
const MMF_TESTERS = defineString('MMF_TESTERS', { default: '' });
const MMF_KMS_KEY = defineString('MMF_KMS_KEY', { default: '' });
const MMF_SA = defineString('MMF_SA');
const MMF_CLIENT_ID = defineString('MMF_CLIENT_ID', { default: '' });
const MMF_REDIRECT_URI = defineString('MMF_REDIRECT_URI', { default: 'https://krok-1d60a.web.app/connect/mapmyfitness/callback' });
const mmfOffered = (uid: string) => mmfOfferedTo(uid, MMF_ENABLED.value(), MMF_TESTERS.value());
/**
 * Strava push (docs/STRAVA.md). Off for everyone until STRAVA_ENABLED; the listed test accounts (labels) see it before.
 * STRAVA_KMS_KEY encrypts the tokens; STRAVA_SA is the only identity that can decrypt them (upload, checks, revoke).
 * The client secret is read from Secret Manager when needed, so this deploys before the Strava API app exists.
 */
const STRAVA_ENABLED = defineBoolean('STRAVA_ENABLED', { default: false });
const STRAVA_TESTERS = defineString('STRAVA_TESTERS', { default: '' });
const STRAVA_CLIENT_ID = defineString('STRAVA_CLIENT_ID', { default: '' });
const STRAVA_KMS_KEY = defineString('STRAVA_KMS_KEY', { default: '' });
const STRAVA_SA = defineString('STRAVA_SA');
const STRAVA_API_BASE_URL = defineString('STRAVA_API_BASE_URL', { default: 'https://www.strava.com/api/v3' });
const STRAVA_ATHLETE_CAP = defineString('STRAVA_ATHLETE_CAP', { default: '10' });
/** webhookVerifyToken(client secret), worked out at deploy: Strava's subscription check must be answered within 2 seconds. */
const STRAVA_WEBHOOK_TOKEN = defineString('STRAVA_WEBHOOK_TOKEN', { default: '' });
const stravaOffered = (uid: string) => stravaOfferedTo(uid, STRAVA_ENABLED.value(), STRAVA_TESTERS.value());
/** Google Antigravity OAuth sign-in (docs/integrations/plans/ai-antigravity.md). Off until legal text is approved and owner enables it; testers and reviewer accounts can test before. */
const ANTIGRAVITY_ENABLED = defineBoolean('ANTIGRAVITY_ENABLED', { default: false });
const ANTIGRAVITY_TESTERS = defineString('ANTIGRAVITY_TESTERS', { default: '' });
const antigravityAllowed = (uid: string) =>
  isReviewerUid(uid) || account.featureOfferedTo(uid, ANTIGRAVITY_ENABLED.value(), ANTIGRAVITY_TESTERS.value());
/** Muse (Meta) OAuth sign-in (docs/integrations/plans/ai-muse.md). Off until legal text is approved and owner enables it; testers and reviewer accounts can test before. */
const MUSE_ENABLED = defineBoolean('MUSE_ENABLED', { default: false });
const MUSE_TESTERS = defineString('MUSE_TESTERS', { default: '' });
const museAllowed = (uid: string) =>
  isReviewerUid(uid) || account.featureOfferedTo(uid, MUSE_ENABLED.value(), MUSE_TESTERS.value());
/** Perplexity OAuth sign-in (docs/integrations/plans/ai-perplexity.md). Off until legal text is approved and owner enables it; testers and reviewer accounts can test before. */
const PERPLEXITY_ENABLED = defineBoolean('PERPLEXITY_ENABLED', { default: false });
const PERPLEXITY_TESTERS = defineString('PERPLEXITY_TESTERS', { default: '' });
const perplexityAllowed = (uid: string) =>
  isReviewerUid(uid) || account.featureOfferedTo(uid, PERPLEXITY_ENABLED.value(), PERPLEXITY_TESTERS.value());
/** Grok OAuth sign-in (docs/integrations/plans/ai-grok.md). Off until legal text is approved and owner enables it; testers and reviewer accounts can test before. */
const GROK_ENABLED = defineBoolean('GROK_ENABLED', { default: false });
const GROK_TESTERS = defineString('GROK_TESTERS', { default: '' });
const grokAllowed = (uid: string) =>
  isReviewerUid(uid) || account.featureOfferedTo(uid, GROK_ENABLED.value(), GROK_TESTERS.value());
/** Manus OAuth sign-in (docs/integrations/plans/ai-manus.md). Off until legal text is approved and owner enables it; testers and reviewer accounts can test before. */
const MANUS_ENABLED = defineBoolean('MANUS_ENABLED', { default: false });
const MANUS_TESTERS = defineString('MANUS_TESTERS', { default: '' });
const manusAllowed = (uid: string) =>
  isReviewerUid(uid) || account.featureOfferedTo(uid, MANUS_ENABLED.value(), MANUS_TESTERS.value());
/** Notion Custom Agents OAuth sign-in (docs/integrations/plans/ai-notion-agents.md). Off until legal text is approved and owner enables it; testers and reviewer accounts can test before. */
const NOTION_ENABLED = defineBoolean('NOTION_ENABLED', { default: false });
const NOTION_TESTERS = defineString('NOTION_TESTERS', { default: '' });
const notionAllowed = (uid: string) =>
  isReviewerUid(uid) || account.featureOfferedTo(uid, NOTION_ENABLED.value(), NOTION_TESTERS.value());
/** Developer agents OAuth sign-in & RFC 8628 device flow (docs/integrations/plans/ai-developer-agents.md). Off until legal text is approved and owner enables it. */
const DEV_AGENTS_ENABLED = defineBoolean('DEV_AGENTS_ENABLED', { default: false });
const DEV_AGENTS_TESTERS = defineString('DEV_AGENTS_TESTERS', { default: '' });
const devAgentsAllowed = (uid: string) =>
  isReviewerUid(uid) || account.featureOfferedTo(uid, DEV_AGENTS_ENABLED.value(), DEV_AGENTS_TESTERS.value());
const isProviderAllowed = (provider: Provider, uid: string): boolean => {
  switch (provider) {
    case 'antigravity': return antigravityAllowed(uid);
    case 'muse': return museAllowed(uid);
    case 'perplexity': return perplexityAllowed(uid);
    case 'grok': return grokAllowed(uid);
    case 'manus': return manusAllowed(uid);
    case 'notion': return notionAllowed(uid);
    case 'codex':
    case 'claudecode':
    case 'cursor':
    case 'geminicli':
    case 'openclaw':
    case 'hermes':
    case 'devagent':
      return devAgentsAllowed(uid);
    default: return true;
  }
};

initializeApp();
installReadCounter();
setGlobalOptions({ region: REGION, serviceAccount: RUNTIME_SA });

/** A scheduled job that logs its Firestore read counts when it ends (src/readcount.ts). */
const scheduled = ((opts: unknown, handler: (event: unknown) => unknown) =>
  (onSchedule as (o: unknown, h: (e: unknown) => Promise<void>) => unknown)(opts, async (event) => {
    try { await handler(event); } finally { flushReadCounts(); }
  })) as unknown as typeof onSchedule;

let cached: ReturnType<typeof makeDeps> | undefined;
function makeDeps() {
  const db = getFirestore();
  const storage = getStorage();
  const tokens = new FirestoreTokens(db);
  return {
    db,
    meta: new FirestoreMeta(db),
    incoming: new GcsBlobs(storage.bucket(INCOMING_BUCKET.value())),
    data: new GcsBlobs(storage.bucket(DATA_BUCKET.value())),
    tokens,
  };
}
const deps = () => (cached ??= makeDeps());
let cachedOAuth: KrokOAuth | undefined;
const oauth = () => (cachedOAuth ??= new KrokOAuth(
  new FirestoreOAuthStore(deps().db),
  OAUTH_BASE_URL.value(),
  Date.now,
  isProviderAllowed,
));
let cachedRouter: ReturnType<typeof createOAuthRouter> | undefined;
let cachedPlans: FirestorePlanStore | undefined;
const plans = () => (cachedPlans ??= new FirestorePlanStore(deps().db));
let cachedAdc: ReturnType<typeof applicationDefault> | undefined;
const kmsToken = async () => (await (cachedAdc ??= applicationDefault()).getAccessToken()).access_token;
/** Throws (mapped to "unavailable") when the key is not configured, so connecting fails cleanly instead of storing a password unencrypted. */
const crypter = () => {
  try { return new KmsCrypter(FINAL_SURGE_KMS_KEY.value(), kmsToken); }
  catch { throw new AccountError('unavailable', 'Final Surge is not available right now.'); }
};
let cachedIcu: FirestoreIntervalsStore | undefined;
const icuStore = () => (cachedIcu ??= new FirestoreIntervalsStore(deps().db));
const icuCrypter = () => {
  try { return new KmsCrypter(INTERVALS_KMS_KEY.value(), kmsToken, fetch, 'krok-intervals'); }
  catch { throw new AccountError('unavailable', 'Intervals.icu is not available right now.'); }
};
const projectId = () => process.env.GCLOUD_PROJECT ?? process.env.GCP_PROJECT ?? (JSON.parse(process.env.FIREBASE_CONFIG ?? '{}') as { projectId?: string }).projectId ?? '';
let cachedIcuSecret: { value: string; at: number } | undefined;
/** KROK's Intervals.icu client secret from Secret Manager (cached 10 minutes). Empty when not set up yet. */
async function icuClientSecret(): Promise<string> {
  if (cachedIcuSecret && Date.now() - cachedIcuSecret.at < 600_000) return cachedIcuSecret.value;
  const res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${projectId()}/secrets/intervals-client-secret/versions/latest:access`, {
    headers: { Authorization: `Bearer ${await kmsToken()}` }, signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) { log.warn('intervals problem', { job: 'intervalsCallback', check: 'client_secret', code: String(res.status) }); return ''; }
  const j = await res.json() as { payload?: { data?: string } };
  const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
  cachedIcuSecret = { value, at: Date.now() };
  return value;
}
const INTERVALS_QUEUE = `locations/${REGION}/functions/intervalsSyncTask`;
const enqueueIntervals = (uid: string, delaySeconds = 0, id?: string) =>
  getFunctions().taskQueue(INTERVALS_QUEUE).enqueue({ uid }, { scheduleDelaySeconds: delaySeconds, ...(id ? { id } : {}) });
let cachedPolar: FirestorePolarStore | undefined;
const polarStore = () => (cachedPolar ??= new FirestorePolarStore(deps().db));
const polarCrypter = () => {
  try { return new KmsCrypter(POLAR_KMS_KEY.value(), kmsToken, fetch, 'krok-polar'); }
  catch { throw new AccountError('unavailable', 'Polar is not available right now.'); }
};
const polarSecretCache = new Map<string, { value: string; at: number }>();
async function readPolarSecret(name: string, job: string, warnMissing = true): Promise<string> {
  const hit = polarSecretCache.get(name);
  if (hit && Date.now() - hit.at < 600_000) return hit.value;
  const res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${projectId()}/secrets/${name}/versions/latest:access`, {
    headers: { Authorization: `Bearer ${await kmsToken()}` }, signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    if (warnMissing) log.warn('polar problem', { job, check: name, code: String(res.status) });
    return '';
  }
  const j = await res.json() as { payload?: { data?: string } };
  const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
  polarSecretCache.set(name, { value, at: Date.now() });
  return value;
}
async function polarConfig(job: string) {
  const v4ClientId = POLAR_CLIENT_ID.value();
  const v3ClientId = POLAR_V3_CLIENT_ID.value() || v4ClientId;
  const v4ClientSecret = await readPolarSecret('polar-client-secret', job);
  const v3ClientSecret = POLAR_V3_CLIENT_ID.value()
    ? (await readPolarSecret('polar-v3-client-secret', job, false)) || v4ClientSecret
    : v4ClientSecret;
  return { v4ClientId, v4ClientSecret, v3ClientId, v3ClientSecret, redirectUri: POLAR_REDIRECT_URI.value() };
}
const POLAR_QUEUE = `locations/${REGION}/functions/polarSyncTask`;
const enqueuePolar = (
  uid: string,
  delaySeconds = 0,
  id?: string,
  revokeTokens?: { v4Token: string | null; v3Token: string | null },
) =>
  getFunctions().taskQueue(POLAR_QUEUE).enqueue(
    revokeTokens ? { uid, revokeTokens } : { uid },
    { scheduleDelaySeconds: delaySeconds, ...(id ? { id } : {}) },
  );
let cachedC2: FirestoreConcept2Store | undefined;
const c2Store = () => (cachedC2 ??= new FirestoreConcept2Store(deps().db));
const c2Crypter = () => {
  try { return new KmsCrypter(CONCEPT2_KMS_KEY.value(), kmsToken, fetch, 'krok-concept2'); }
  catch { throw new AccountError('unavailable', 'Concept2 is not available right now.'); }
};
let cachedC2Secret: { value: string; at: number } | undefined;
async function c2ClientSecret(job: string): Promise<string> {
  if (cachedC2Secret && Date.now() - cachedC2Secret.at < 600_000) return cachedC2Secret.value;
  const res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${projectId()}/secrets/concept2-client-secret/versions/latest:access`, {
    headers: { Authorization: `Bearer ${await kmsToken()}` }, signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) { log.warn('concept2 problem', { job, check: 'client_secret', code: String(res.status) }); return ''; }
  const j = await res.json() as { payload?: { data?: string } };
  const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
  cachedC2Secret = { value, at: Date.now() };
  return value;
}
const CONCEPT2_QUEUE = `locations/${REGION}/functions/concept2SyncTask`;
const enqueueConcept2 = (uid: string, delaySeconds = 0, id?: string) =>
  getFunctions().taskQueue(CONCEPT2_QUEUE).enqueue({ uid }, { scheduleDelaySeconds: delaySeconds, ...(id ? { id } : {}) });
let cachedLyfta: FirestoreLyftaStore | undefined;
const lyftaStore = () => (cachedLyfta ??= new FirestoreLyftaStore(deps().db));
const lyftaCrypter = () => {
  try { return new KmsCrypter(LYFTA_KMS_KEY.value(), kmsToken, fetch, 'krok:lyfta:token:v1'); }
  catch { throw new AccountError('unavailable', 'Lyfta is not available right now.'); }
};
let cachedLyftaSecret: { value: string; at: number } | undefined;
/** Optional Lyfta client secret from Secret Manager (public PKCE clients need none). Cached 10 minutes. */
async function lyftaClientSecret(): Promise<string> {
  if (cachedLyftaSecret && Date.now() - cachedLyftaSecret.at < 600_000) return cachedLyftaSecret.value;
  try {
    const res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${projectId()}/secrets/lyfta-client-secret/versions/latest:access`, {
      headers: { Authorization: `Bearer ${await kmsToken()}` }, signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) { cachedLyftaSecret = { value: '', at: Date.now() }; return ''; }
    const j = await res.json() as { payload?: { data?: string } };
    const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
    cachedLyftaSecret = { value, at: Date.now() };
    return value;
  } catch {
    return '';
  }
}
const LYFTA_QUEUE = `locations/${REGION}/functions/lyftaSyncTask`;
let cachedGh: FirestoreGoogleHealthStore | undefined;
const ghStore = () => (cachedGh ??= new FirestoreGoogleHealthStore(deps().db));
const GH_PURPOSE = 'krok:googlehealth:token:v1';
const ghCrypter = () => {
  try { return new KmsCrypter(GOOGLE_HEALTH_KMS_KEY.value(), kmsToken, fetch, GH_PURPOSE); }
  catch { throw new AccountError('unavailable', 'Google Health is not available right now.'); }
};
let cachedGhSecret: { value: string; at: number } | undefined;
/** Google Health OAuth client secret from Secret Manager (cached 10 minutes); '' when not set up. */
async function ghClientSecret(job: string): Promise<string> {
  if (cachedGhSecret && Date.now() - cachedGhSecret.at < 600_000) return cachedGhSecret.value;
  try {
    const res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${projectId()}/secrets/googlehealth-client-secret/versions/latest:access`, {
      headers: { Authorization: `Bearer ${await kmsToken()}` }, signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) { log.warn('googlehealth problem', { job, check: 'client_secret', code: String(res.status) }); return ''; }
    const j = (await res.json()) as { payload?: { data?: string } };
    const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
    cachedGhSecret = { value, at: Date.now() };
    return value;
  } catch {
    log.warn('googlehealth problem', { job, check: 'client_secret', code: 'network' });
    return '';
  }
}
const GOOGLE_HEALTH_QUEUE = `locations/${REGION}/functions/googleHealthSyncTask`;
const enqueueGoogleHealth = (data: { uid: string; revokeTokens?: string }, delaySeconds = 0, id?: string) =>
  getFunctions().taskQueue(GOOGLE_HEALTH_QUEUE).enqueue(data, { scheduleDelaySeconds: delaySeconds, ...(id ? { id } : {}) });
let cachedAt: FirestoreAirthingsStore | undefined;
const atStore = () => (cachedAt ??= new FirestoreAirthingsStore(deps().db));
const AT_PURPOSE = 'krok:airthings:credentials:v1';
const atCrypter = () => {
  try { return new KmsCrypter(AIRTHINGS_KMS_KEY.value(), kmsToken, fetch, AT_PURPOSE); }
  catch { throw new AccountError('unavailable', 'Airthings is not available right now.'); }
};
const AIRTHINGS_QUEUE = `locations/${REGION}/functions/airthingsSyncTask`;
const enqueueAirthings = (data: { uid: string }, delaySeconds = 0, id?: string) =>
  getFunctions().taskQueue(AIRTHINGS_QUEUE).enqueue(data, { scheduleDelaySeconds: delaySeconds, ...(id ? { id } : {}) });
const enqueueLyfta = (uid: string, delaySeconds = 0, id?: string) =>
  getFunctions().taskQueue(LYFTA_QUEUE).enqueue({ uid }, { scheduleDelaySeconds: delaySeconds, ...(id ? { id } : {}) });
let cachedWt: FirestoreWithingsStore | undefined;
const wtStore = () => (cachedWt ??= new FirestoreWithingsStore(deps().db));
const wtCrypter = () => {
  try { return new KmsCrypter(WITHINGS_KMS_KEY.value(), kmsToken, fetch, 'krok-withings'); }
  catch { throw new AccountError('unavailable', 'Withings is not available right now.'); }
};
let cachedWtSecret: { value: string; at: number } | undefined;
async function wtClientSecret(job: string): Promise<string> {
  if (cachedWtSecret && Date.now() - cachedWtSecret.at < 600_000) return cachedWtSecret.value;
  const res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${projectId()}/secrets/withings-client-secret/versions/latest:access`, {
    headers: { Authorization: `Bearer ${await kmsToken()}` }, signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) { log.warn('withings problem', { job, check: 'client_secret', code: String(res.status) }); return ''; }
  const j = await res.json() as { payload?: { data?: string } };
  const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
  cachedWtSecret = { value, at: Date.now() };
  return value;
}
const WITHINGS_QUEUE = `locations/${REGION}/functions/withingsSyncTask`;
const enqueueWithings = (data: { uid: string; revoke?: boolean; revokeTokens?: string }, delaySeconds = 0, id?: string) =>
  getFunctions().taskQueue(WITHINGS_QUEUE).enqueue(data, { scheduleDelaySeconds: delaySeconds, ...(id ? { id } : {}) });
let cachedWh: FirestoreWahooStore | undefined;
const whStore = () => (cachedWh ??= new FirestoreWahooStore(deps().db));
const whCrypter = () => {
  try { return new KmsCrypter(WAHOO_KMS_KEY.value(), kmsToken, fetch, 'krok-wahoo'); }
  catch { throw new AccountError('unavailable', 'Wahoo is not available right now.'); }
};
let cachedWhSecret: { value: string; at: number } | undefined;
async function whClientSecret(job: string): Promise<string> {
  if (cachedWhSecret && Date.now() - cachedWhSecret.at < 600_000) return cachedWhSecret.value;
  const res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${projectId()}/secrets/wahoo-client-secret/versions/latest:access`, {
    headers: { Authorization: `Bearer ${await kmsToken()}` }, signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) { log.warn('wahoo problem', { job, check: 'client_secret', code: String(res.status) }); return ''; }
  const j = await res.json() as { payload?: { data?: string } };
  const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
  cachedWhSecret = { value, at: Date.now() };
  return value;
}
let cachedWhWebhook: { value: string; at: number } | undefined;
async function whWebhookToken(job: string): Promise<string> {
  if (cachedWhWebhook && Date.now() - cachedWhWebhook.at < 600_000) return cachedWhWebhook.value;
  const res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${projectId()}/secrets/wahoo-webhook-token/versions/latest:access`, {
    headers: { Authorization: `Bearer ${await kmsToken()}` }, signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) { log.warn('wahoo problem', { job, check: 'webhook_token', code: String(res.status) }); return ''; }
  const j = await res.json() as { payload?: { data?: string } };
  const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
  cachedWhWebhook = { value, at: Date.now() };
  return value;
}
const WAHOO_QUEUE = `locations/${REGION}/functions/wahooSyncTask`;
const enqueueWahoo = (data: { uid: string; disconnectVersion?: number; revokeTokens?: string }, delaySeconds = 0, id?: string) =>
  getFunctions().taskQueue(WAHOO_QUEUE).enqueue(data, { scheduleDelaySeconds: delaySeconds, ...(id ? { id } : {}) });
let cachedSu: FirestoreSuuntoStore | undefined;
const suStore = () => (cachedSu ??= new FirestoreSuuntoStore(deps().db));
const suCrypter = () => {
  try { return new KmsCrypter(SUUNTO_KMS_KEY.value(), kmsToken, fetch, 'krok-suunto'); }
  catch { throw new AccountError('unavailable', 'Suunto is not available right now.'); }
};
async function readSuuntoSecret(secretName: string, check: string, job: string, cache: { value: string; at: number } | undefined, setCache: (v: { value: string; at: number }) => void): Promise<string> {
  if (cache && Date.now() - cache.at < 600_000) return cache.value;
  const res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${projectId()}/secrets/${secretName}/versions/latest:access`, {
    headers: { Authorization: `Bearer ${await kmsToken()}` }, signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) { log.warn('suunto problem', { job, check, code: String(res.status) }); return ''; }
  const j = await res.json() as { payload?: { data?: string } };
  const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
  setCache({ value, at: Date.now() });
  return value;
}
let cachedSuSecret: { value: string; at: number } | undefined;
const suClientSecret = (job: string) => readSuuntoSecret('suunto-client-secret', 'client_secret', job, cachedSuSecret, (v) => { cachedSuSecret = v; });
let cachedSuSubKey: { value: string; at: number } | undefined;
const suSubscriptionKey = (job: string) => readSuuntoSecret('suunto-subscription-key', 'subscription_key', job, cachedSuSubKey, (v) => { cachedSuSubKey = v; });
let cachedSuWebhook: { value: string; at: number } | undefined;
const suWebhookSecret = (job: string) => readSuuntoSecret('suunto-webhook-secret', 'webhook_secret', job, cachedSuWebhook, (v) => { cachedSuWebhook = v; });
const SUUNTO_QUEUE = `locations/${REGION}/functions/suuntoSyncTask`;
const enqueueSuunto = (data: { uid: string; disconnectVersion?: number; revokeTokens?: string }, delaySeconds = 0, id?: string) =>
  getFunctions().taskQueue(SUUNTO_QUEUE).enqueue(data, { scheduleDelaySeconds: delaySeconds, ...(id ? { id } : {}) });
let cachedStrava: FirestoreStravaStore | undefined;
const stravaStore = () => (cachedStrava ??= new FirestoreStravaStore(deps().db));
const stravaUnavailable = () => new AccountError('unavailable', 'Strava is not available right now.');
const stravaCrypter = () => {
  try { return new KmsCrypter(STRAVA_KMS_KEY.value(), kmsToken, fetch, 'krok-strava'); }
  catch { throw stravaUnavailable(); }
};
/** A Strava client; with `secret`, one that may exchange, refresh and revoke tokens. */
async function stravaClient(secret: boolean): Promise<StravaClient> {
  const clientId = STRAVA_CLIENT_ID.value();
  if (!clientId) throw stravaUnavailable();
  let clientSecret = '';
  if (secret) {
    clientSecret = (await readStravaSecret(process.env.GCLOUD_PROJECT ?? '', kmsToken).catch(() => null)) ?? '';
    if (!clientSecret) throw stravaUnavailable();
  }
  return new StravaClient({ clientId, clientSecret, apiBase: STRAVA_API_BASE_URL.value(),
    onUsage: (u) => { if (u.shortPct >= 70 || u.dailyPct >= 70) log.warn('strava problem', { check: 'rate_usage', short: u.shortPct, daily: u.dailyPct }); } });
}
const stravaRedirectUri = () => `${OAUTH_BASE_URL.value()}/strava/callback`;
async function userGeneration(uid: string): Promise<number | null> {
  const u = (await deps().db.collection('users').doc(uid).get()).data() as UserDoc | undefined;
  return !u || u.deleting ? null : u.generation;
}
const STRAVA_POLL_QUEUE = `locations/${REGION}/functions/stravaPollTask`;
const STRAVA_REVOKE_QUEUE = `locations/${REGION}/functions/stravaRevokeTask`;
const STRAVA_DEAUTH_QUEUE = `locations/${REGION}/functions/stravaDeauthTask`;
const enqueueStravaPoll = async (uid: string, workoutId: string, connGen: number, delaySeconds: number, attempt = 0) => {
  const id = `sp-${createHash('sha256').update(`${uid}/${workoutId}/${connGen}/${attempt}`).digest('hex').slice(0, 32)}`;
  try { await getFunctions().taskQueue(STRAVA_POLL_QUEUE).enqueue({ uid, workoutId, connGen, attempt }, { scheduleDelaySeconds: delaySeconds, id }); }
  catch (err) { if ((err as { code?: string }).code !== 'functions/task-already-exists') throw err; }
};
const enqueueStravaRevoke = (uid: string, tokens: string) => getFunctions().taskQueue(STRAVA_REVOKE_QUEUE).enqueue({ uid, tokens });
/** Account deletion: every provider that holds a token of the person revokes it before their data goes. */
async function beforeDelete(uid: string): Promise<void> {
  const store = stravaStore();
  // Throws when the revoke cannot be queued: the purge task retries, and the connection is kept until it can be.
  await disconnectSV(store, uid, enqueueStravaRevoke);
  await store.deleteStates(uid);
  await intervalsBeforeDelete({ store: icuStore(), enqueueRevokeToken: (u, token) => getFunctions().taskQueue(INTERVALS_QUEUE).enqueue({ uid: u, token }) }, uid);
  const d = deps();
  await disconnectPL({
    store: polarStore(),
    sources: { meta: d.meta, data: d.data },
    enqueueRevoke: (u, tokens) => enqueuePolar(u, 0, undefined, tokens),
    throwOnQueueError: true,
  }, uid);
  await lyftaBeforeDelete({ store: lyftaStore(), enqueueRevokeToken: (u, tokens) => getFunctions().taskQueue(LYFTA_QUEUE).enqueue({ uid: u, revokeTokens: tokens }) }, uid);
  await withingsBeforeDelete({ store: wtStore(), enqueueRevokeToken: (u, tokens) => enqueueWithings({ uid: u, revokeTokens: tokens }) }, uid);
  await googleHealthBeforeDelete({ store: ghStore(), enqueueRevokeToken: (u, tokens) => enqueueGoogleHealth({ uid: u, revokeTokens: tokens }) }, uid);
  await airthingsBeforeDelete(atStore(), uid);
  await wahooBeforeDelete({ store: whStore(), enqueueRevokeToken: (u, tokens) => enqueueWahoo({ uid: u, revokeTokens: tokens }) }, uid);
  await suuntoBeforeDelete(suStore(), uid, (u, tokens) => enqueueSuunto({ uid: u, revokeTokens: tokens }));
  await garminBeforeDelete(gmnStore(), uid);
  await disconnectXT({ store: xertStore(), enqueueRevoke: enqueueXertRevoke, now: Date.now }, uid);
  await disconnectRG({ store: rwgpsStore(), enqueueRevoke: enqueueRwgpsRevoke, now: Date.now }, uid);
  await disconnectNL({ store: nolioStore(), enqueueRevoke: enqueueNolioRevoke, now: Date.now }, uid);
  await disconnectXH({ store: xhaleStore(), enqueueRevoke: enqueueXhaleRevoke, now: Date.now }, uid);
  await disconnectMMT({ store: mmtStore(), enqueueRevoke: enqueueMmtRevoke, now: Date.now }, uid);
  await disconnectMMF({ store: mmfStore(), enqueueRevoke: enqueueMmfRevoke, now: Date.now }, uid);
}
const purgeDeps = () => { const d = deps(); return { db: d.db, incoming: d.incoming, data: d.data, deleteAuthUser: (u: string) => getAuth().deleteUser(u), beforeDelete }; };

let cachedGmn: FirestoreGarminStore | undefined;
const gmnStore = () => (cachedGmn ??= new FirestoreGarminStore(deps().db));
const gmnDeps = () => {
  const d = deps();
  return { store: gmnStore(), sources: { meta: d.meta, data: d.data, now: Date.now }, userGeneration };
};

let cachedXert: ReturnType<typeof createFirestoreXertStore> | undefined;
const xertStore = () => (cachedXert ??= createFirestoreXertStore(deps().db));
const xertUnavailable = () => new AccountError('unavailable', 'Xert is not available right now.');
const xertCrypter = () => {
  try { return new KmsCrypter(XERT_KMS_KEY.value(), kmsToken, fetch, 'krok-xert'); }
  catch { throw xertUnavailable(); }
};
let cachedXertSecret: { value: string; at: number } | undefined;
async function xertClientSecret(job: string): Promise<string> {
  if (cachedXertSecret && Date.now() - cachedXertSecret.at < 5 * 60_000) return cachedXertSecret.value;
  const project = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || '';
  const res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${project}/secrets/xert-client-secret/versions/latest:access`, {
    headers: { Authorization: `Bearer ${await kmsToken()}` },
  });
  if (!res.ok) {
    log.warn('xert problem', { job, check: 'missing_secret', code: `http_${res.status}` });
    throw xertUnavailable();
  }
  const j = await res.json() as { payload?: { data?: string } };
  const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
  cachedXertSecret = { value, at: Date.now() };
  return value;
}
const XERT_REVOKE_QUEUE = `locations/${REGION}/functions/xertRevokeTask`;
const enqueueXertRevoke = async (uid: string, encryptedTokens: string) => {
  await getFunctions().taskQueue(XERT_REVOKE_QUEUE).enqueue({ uid, encryptedTokens });
};

let cachedRwgps: ReturnType<typeof createFirestoreRwgpsStore> | undefined;
const rwgpsStore = () => (cachedRwgps ??= createFirestoreRwgpsStore(deps().db));
const rwgpsUnavailable = () => new AccountError('unavailable', 'Ride with GPS is not available right now.');
const rwgpsCrypter = () => {
  try { return new KmsCrypter(RWGPS_KMS_KEY.value(), kmsToken, fetch, 'krok-rwgps'); }
  catch { throw rwgpsUnavailable(); }
};
let cachedRwgpsSecret: { value: string; at: number } | undefined;
async function rwgpsClientSecret(job: string): Promise<string> {
  if (cachedRwgpsSecret && Date.now() - cachedRwgpsSecret.at < 5 * 60_000) return cachedRwgpsSecret.value;
  const project = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || '';
  const res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${project}/secrets/rwgps-client-secret/versions/latest:access`, {
    headers: { Authorization: `Bearer ${await kmsToken()}` },
  });
  if (!res.ok) {
    log.warn('rwgps problem', { job, check: 'missing_secret', code: `http_${res.status}` });
    throw rwgpsUnavailable();
  }
  const j = await res.json() as { payload?: { data?: string } };
  const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
  cachedRwgpsSecret = { value, at: Date.now() };
  return value;
}
const RWGPS_REVOKE_QUEUE = `locations/${REGION}/functions/rwgpsRevokeTask`;
const enqueueRwgpsRevoke = async (uid: string, encryptedTokens: string) => {
  await getFunctions().taskQueue(RWGPS_REVOKE_QUEUE).enqueue({ uid, encryptedTokens });
};

let cachedNolio: ReturnType<typeof createFirestoreNolioStore> | undefined;
const nolioStore = () => (cachedNolio ??= createFirestoreNolioStore(deps().db));
const nolioUnavailable = () => new AccountError('unavailable', 'Nolio is not available right now.');
const nolioCrypter = () => {
  try { return new KmsCrypter(NOLIO_KMS_KEY.value(), kmsToken, fetch, 'krok-nolio'); }
  catch { throw nolioUnavailable(); }
};
let cachedNolioSecret: { value: string; at: number } | undefined;
async function nolioClientSecret(job: string): Promise<string> {
  if (cachedNolioSecret && Date.now() - cachedNolioSecret.at < 5 * 60_000) return cachedNolioSecret.value;
  const project = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || '';
  let res: Response;
  try {
    res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${project}/secrets/nolio-client-secret/versions/latest:access`, {
      headers: { Authorization: `Bearer ${await kmsToken()}` },
    });
  } catch {
    log.warn('nolio problem', { job, check: 'missing_secret', code: 'network' });
    throw nolioUnavailable();
  }
  if (!res.ok) {
    log.warn('nolio problem', { job, check: 'missing_secret', code: `http_${res.status}` });
    throw nolioUnavailable();
  }
  const j = await res.json() as { payload?: { data?: string } };
  const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
  if (!value) {
    log.warn('nolio problem', { job, check: 'missing_secret', code: 'empty' });
    throw nolioUnavailable();
  }
  cachedNolioSecret = { value, at: Date.now() };
  return value;
}
const NOLIO_REVOKE_QUEUE = `locations/${REGION}/functions/nolioRevokeTask`;
const enqueueNolioRevoke = async (uid: string, encryptedTokens: string) => {
  await getFunctions().taskQueue(NOLIO_REVOKE_QUEUE).enqueue({ uid, encryptedTokens });
};

let cachedXhale: ReturnType<typeof createFirestoreXhaleStore> | undefined;
const xhaleStore = () => (cachedXhale ??= createFirestoreXhaleStore(deps().db));
const xhaleUnavailable = () => new AccountError('unavailable', 'Train xHale is not available right now.');
const xhaleCrypter = () => {
  try { return new KmsCrypter(XHALE_KMS_KEY.value(), kmsToken, fetch, 'krok-xhale'); }
  catch { throw xhaleUnavailable(); }
};
let cachedXhaleSecret: { value: string; at: number } | undefined;
async function xhaleClientSecret(job: string): Promise<string> {
  if (cachedXhaleSecret && Date.now() - cachedXhaleSecret.at < 5 * 60_000) return cachedXhaleSecret.value;
  const project = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || '';
  let res: Response;
  try {
    res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${project}/secrets/xhale-client-secret/versions/latest:access`, {
      headers: { Authorization: `Bearer ${await kmsToken()}` },
    });
  } catch {
    log.warn('xhale problem', { job, check: 'missing_secret', code: 'network' });
    throw xhaleUnavailable();
  }
  if (!res.ok) {
    log.warn('xhale problem', { job, check: 'missing_secret', code: `http_${res.status}` });
    throw xhaleUnavailable();
  }
  const j = await res.json() as { payload?: { data?: string } };
  const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
  if (!value) {
    log.warn('xhale problem', { job, check: 'missing_secret', code: 'empty' });
    throw xhaleUnavailable();
  }
  cachedXhaleSecret = { value, at: Date.now() };
  return value;
}
const XHALE_REVOKE_QUEUE = `locations/${REGION}/functions/xhaleRevokeTask`;
const enqueueXhaleRevoke = async (uid: string, encryptedTokens: string) => {
  await getFunctions().taskQueue(XHALE_REVOKE_QUEUE).enqueue({ uid, encryptedTokens });
};

let cachedMmt: ReturnType<typeof createFirestoreMmtStore> | undefined;
const mmtStore = () => (cachedMmt ??= createFirestoreMmtStore(deps().db));
const mmtUnavailable = () => new AccountError('unavailable', 'Map My Tracks is not available right now.');
const mmtCrypter = () => {
  try { return new KmsCrypter(MMT_KMS_KEY.value(), kmsToken, fetch, 'krok-mmt'); }
  catch { throw mmtUnavailable(); }
};
let cachedMmtSecret: { value: string; at: number } | undefined;
async function mmtClientSecret(job: string): Promise<string> {
  if (cachedMmtSecret && Date.now() - cachedMmtSecret.at < 5 * 60_000) return cachedMmtSecret.value;
  const project = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || '';
  let res: Response;
  try {
    res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${project}/secrets/mmt-client-secret/versions/latest:access`, {
      headers: { Authorization: `Bearer ${await kmsToken()}` },
    });
  } catch {
    log.warn('mmt problem', { job, check: 'missing_secret', code: 'network' });
    throw mmtUnavailable();
  }
  if (!res.ok) {
    log.warn('mmt problem', { job, check: 'missing_secret', code: `http_${res.status}` });
    throw mmtUnavailable();
  }
  const j = await res.json() as { payload?: { data?: string } };
  const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
  if (!value) {
    log.warn('mmt problem', { job, check: 'missing_secret', code: 'empty' });
    throw mmtUnavailable();
  }
  cachedMmtSecret = { value, at: Date.now() };
  return value;
}
const MMT_REVOKE_QUEUE = `locations/${REGION}/functions/mmtRevokeTask`;
const enqueueMmtRevoke = async (uid: string, encryptedTokens: string) => {
  await getFunctions().taskQueue(MMT_REVOKE_QUEUE).enqueue({ uid, encryptedTokens });
};

let cachedMmf: ReturnType<typeof createFirestoreMmfStore> | undefined;
const mmfStore = () => (cachedMmf ??= createFirestoreMmfStore(deps().db));
const mmfUnavailable = () => new AccountError('unavailable', 'MapMyFitness is not available right now.');
const mmfCrypter = () => {
  try { return new KmsCrypter(MMF_KMS_KEY.value(), kmsToken, fetch, 'krok-mmf'); }
  catch { throw mmfUnavailable(); }
};
let cachedMmfSecret: { value: string; at: number } | undefined;
async function mmfClientSecret(job: string): Promise<string> {
  if (cachedMmfSecret && Date.now() - cachedMmfSecret.at < 5 * 60_000) return cachedMmfSecret.value;
  const project = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || '';
  let res: Response;
  try {
    res = await fetch(`https://secretmanager.googleapis.com/v1/projects/${project}/secrets/mmf-client-secret/versions/latest:access`, {
      headers: { Authorization: `Bearer ${await kmsToken()}` },
    });
  } catch {
    log.warn('mmf problem', { job, check: 'missing_secret', code: 'network' });
    throw mmfUnavailable();
  }
  if (!res.ok) {
    log.warn('mmf problem', { job, check: 'missing_secret', code: `http_${res.status}` });
    throw mmfUnavailable();
  }
  const j = await res.json() as { payload?: { data?: string } };
  const value = Buffer.from(j.payload?.data ?? '', 'base64').toString('utf8').trim();
  if (!value) {
    log.warn('mmf problem', { job, check: 'missing_secret', code: 'empty' });
    throw mmfUnavailable();
  }
  cachedMmfSecret = { value, at: Date.now() };
  return value;
}
const MMF_REVOKE_QUEUE = `locations/${REGION}/functions/mmfRevokeTask`;
const enqueueMmfRevoke = async (uid: string, encryptedTokens: string) => {
  await getFunctions().taskQueue(MMF_REVOKE_QUEUE).enqueue({ uid, encryptedTokens });
};

const FINAL_SURGE_QUEUE = `locations/${REGION}/functions/finalSurgeSyncTask`;
const enqueueFinalSurge = (uid: string, delaySeconds = 0, id?: string) =>
  getFunctions().taskQueue(FINAL_SURGE_QUEUE).enqueue({ uid }, { scheduleDelaySeconds: delaySeconds, ...(id ? { id } : {}) });

let cachedDemand: { store: DemandStore; router: ReturnType<typeof createDemandRouter> } | undefined;
/** The site is served on both Hosting domains of the project; demand events are accepted from either. */
const siteOrigins = (base: string) => {
  const u = new URL(base), project = u.hostname.replace(/\.(web\.app|firebaseapp\.com)$/, '');
  return project === u.hostname ? [u.origin] : [`https://${project}.web.app`, `https://${project}.firebaseapp.com`];
};
const demand = () => {
  if (cachedDemand) return cachedDemand;
  const store = new DemandStore(deps().db);
  return (cachedDemand = { store, router: createDemandRouter(store, deps().tokens, siteOrigins(OAUTH_BASE_URL.value())) });
};

// 256MiB ran out of memory on consent (Firebase Auth token check + Firestore transaction) on 2026-12-12; 1GiB leaves
// ample headroom at negligible cost (billed only while a sign-in runs). The "A server ran out of memory" alert watches it.
export const authorization = onRequest({ memory: '1GiB', invoker: 'public', timeoutSeconds: 30 }, (req, res) => {
  // The Android demand test (counted App Store redirect, page events, Android sign-ups) never touches OAuth state.
  if (req.path === '/go/ios' || req.path.startsWith('/oauth/demand/')) { demand().router(req, res); return; }
  cachedRouter ??= createOAuthRouter(oauth(), async (token) => {
    const decoded = await getAuth().verifyIdToken(token, true);
    return { uid: decoded.uid, apple: decoded.firebase.sign_in_provider === 'apple.com', reviewer: decoded.krokReviewer === true && decoded.firebase.sign_in_provider === 'password' };
  }, deps().tokens, (request) => demand().store.markConnected(request));
  cachedRouter(req, res);
});

// ---- Ingestion ------------------------------------------------------------------------------

export const ingest = onObjectFinalized(
  // Most uploads are small background syncs: several share one instance to cut cost (see docs/COSTS.md).
  { bucket: INCOMING_BUCKET, memory: '2GiB', cpu: 1, timeoutSeconds: 300, retry: true, maxInstances: 40, concurrency: 4 },
  async (event) => {
    const d = deps();
    await ingestObject(event.data.name, {
      incoming: d.incoming,
      data: d.data,
      meta: d.meta,
      onReconcileDone: (uid, type, rid, sharedFrom) => finishReconcile(d, uid, type, rid, sharedFrom).then(() => undefined),
    }, { sha256: event.data.metadata?.sha256 ?? '' });
  },
);

// ---- MCP connector --------------------------------------------------------------------------

export const mcp = onRequest(
  { memory: '2GiB', cpu: 1, timeoutSeconds: 60, concurrency: 4, maxInstances: 20, invoker: 'public' },
  async (req, res) => {
    const d = deps();
    try {
      await handleMcp(req, res, { tokens: d.tokens, limiter: d.tokens, accessLog: d.tokens, connections: d.tokens, meta: d.meta, data: d.data, incoming: d.incoming, oauth: oauth(),
        plans: plans(), planToolsFor: finalSurgeOffered, intervals: icuStore(), intervalsFor: intervalsOffered, watch: watchDeps(), watchFor: watchOffered });
    } catch (err) {
      log.error('mcp request failed', { code: (err as { code?: string }).code ?? 'internal' });
      if (!res.headersSent) res.status(500).json({ error: 'internal' });
    }
  },
);

export const analyticsMcp = onRequest(
  { memory: '512MiB', cpu: 1, timeoutSeconds: 60, concurrency: 8, maxInstances: 5, invoker: 'public' },
  async (req, res) => {
    try { await handleAnalyticsMcp(req, res, { db: deps().db, limiter: deps().tokens, insights: INSIGHTS_ENABLED.value() }); }
    catch (err) {
      log.error('analytics mcp request failed', { code: (err as { code?: string }).code ?? 'internal' });
      if (!res.headersSent) res.status(500).set('Cache-Control', 'no-store').json({ error: 'internal' });
    }
  },
);

export const healthz = onRequest({ memory: '256MiB', invoker: 'public' }, (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ ok: true, time: new Date().toISOString() });
});

// ---- App-facing actions (require Firebase Auth; App Check enforced once validated) -----------

function uidOf(req: CallableRequest): string {
  if (!req.auth?.uid) throw new HttpsError('unauthenticated', 'Sign-in required.');
  return req.auth.uid;
}

function wrap<T>(fn: (req: CallableRequest) => Promise<T>) {
  return async (req: CallableRequest) => {
    try {
      return await fn(req);
    } catch (err) {
      if (err instanceof AccountError || err instanceof AnalyticsEventError) throw new HttpsError(err.code, err.message);
      throw err;
    }
  };
}

// 256MiB ran out of memory on getStatus and recordProductEvent (2026-12-12/13); 1GiB for every app call, billed only while one runs.
const callableOpts = { enforceAppCheck: ENFORCE_APP_CHECK, memory: '1GiB' as const };

export const registerDevice = onCall(callableOpts, wrap((req) => account.registerDevice(deps().db, uidOf(req), (req.data as { tz?: unknown })?.tz)));

export const recordProductEvent = onCall(callableOpts, wrap((req) => recordAnalyticsEvent(deps().db, uidOf(req), req.data, Date.now(),
  { apple: (req.auth?.token.firebase as { sign_in_provider?: string } | undefined)?.sign_in_provider === 'apple.com' })));

export const createConnectorLink = onCall(callableOpts, wrap(async (req) => {
  const uid = uidOf(req);
  const provider = parseProvider((req.data as { provider?: unknown })?.provider);
  if (!(await deps().tokens.hit(`link_${uid}`, 20, 3_600_000))) throw new HttpsError('resource-exhausted', 'Too many new links. Try again later.');
  return account.createConnectorLink(deps().db, uid, provider, PUBLIC_BASE_URL.value());
}));

let watchDepsCache: WatchDeps | undefined;
/** The Watch queue; the phone is woken with a silent push only while PUSH_ENABLED is on and it has a push token. */
function watchDeps(): WatchDeps {
  return watchDepsCache ??= {
    store: new FirestoreWatchStore(deps().db),
    wake: async (uid) => { if (PUSH_ENABLED.value()) await sendSilentWake(deps().db, uid, 'watch'); },
  };
}

/** The phone asks what to put on (or take off) the Watch. */
export const getWatchQueue = onCall(callableOpts, wrap(async (req) => {
  const uid = uidOf(req);
  const tz = (req.data as { tz?: unknown })?.tz;
  return phoneQueue(watchDeps(), uid, watchOffered(uid), typeof tz === 'string' ? tz : 'UTC');
}));

/** The phone reports what it did with each queued item. */
export const reportWatchQueue = onCall(callableOpts, wrap((req) => phoneReport(watchDeps(), uidOf(req), req.data)));

export const getStatus = onCall(callableOpts, wrap(async (req) => {
  const uid = uidOf(req);
  const [status, finalSurge, strava, intervals, polar, concept2, lyfta, withings, googleHealth, airthings, wahoo, suunto, garmin, xert, rwgps, nolio, xhale, mmt, mmf, topUser, watch] = await Promise.all([
    account.getStatus(deps().db, uid, { insightsOffered: insightsOffered(uid) }),
    finalSurgeStatus(plans(), uid, finalSurgeOffered(uid)),
    stravaStatus(stravaStore(), uid, stravaOffered(uid)),
    intervalsStatus(icuStore(), uid, intervalsOffered(uid), wellnessExportOffered(uid)),
    polarStatus(polarStore(), uid, polarOffered(uid)),
    concept2Status(c2Store(), uid, concept2Offered(uid)),
    lyftaStatus(lyftaStore(), uid, lyftaOffered(uid)),
    withingsStatus(wtStore(), uid, withingsOffered(uid)),
    googleHealthStatus(ghStore(), uid, googleHealthOffered(uid)),
    airthingsStatus(atStore(), uid, airthingsOffered(uid)),
    wahooStatus(whStore(), uid, wahooOffered(uid)),
    suuntoStatus(suStore(), uid, suuntoOffered(uid)),
    garminStatus(gmnStore(), uid, garminExportOffered(uid)),
    xertStatus(xertStore(), uid, xertOffered(uid)),
    rwgpsStatus(rwgpsStore(), uid, rwgpsOffered(uid)),
    nolioStatus(nolioStore(), uid, nolioOffered(uid)),
    xhaleStatus(xhaleStore(), uid, xhaleOffered(uid)),
    mmtStatus(mmtStore(), uid, mmtOffered(uid)),
    mmfStatus(mmfStore(), uid, mmfOffered(uid)),
    topUserAsk(deps().db, uid),
    watchStatus(watchDeps(), uid, watchOffered(uid)),
  ]);
  return { ...status, finalSurge, strava, intervals, polar, concept2, lyfta, withings, googleHealth, airthings, wahoo, suunto, garmin, xert, rwgps, nolio, xhale, mmt, mmf, topUserAsk: topUser, connections: { offered: connectionsOffered(uid) }, export: { offered: exportOffered(uid) }, watch };
}));

/** Records the answer; after a yes, queues that person's profile build (see insights/on-consent.ts). Queueing never fails the answer. */
export const setInsightsConsent = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return consentThenQueue(req.data, (now) => account.setInsightsConsent(deps().db, uid, req.data, { offered: insightsOffered(uid), now }),
    (data, opts) => getFunctions().taskQueue(`locations/${REGION}/functions/buildInsightsProfileTask`).enqueue(data, opts), uid);
}));

/**
 * One person's insights profile, queued right after they say yes. Re-checks the yes before writing; a failure is retried
 * twice, then left to the daily job. Does nothing while INSIGHTS_ENABLED is off (as the daily job).
 */
export const buildInsightsProfileTask = onTaskDispatched(
  { retryConfig: { maxAttempts: 3, minBackoffSeconds: 120 }, rateLimits: { maxConcurrentDispatches: 2 }, memory: '2GiB', cpu: 1, timeoutSeconds: 300 },
  async (req) => {
    const uid = (req.data as { uid?: unknown }).uid;
    if (typeof uid !== 'string' || !uid || !INSIGHTS_ENABLED.value()) return;
    const d = deps();
    if ((await buildInsightsProfileFor({ db: d.db, meta: d.meta, data: d.data }, uid)) === 'failed') throw new Error('insights profile build failed');
  },
);
/** "Message us" and the top-user card (feedback/feedback.ts). Rate-limited; the text is never logged. */
export const sendFeedback = onCall(callableOpts, wrap(async (req) => {
  const uid = uidOf(req);
  if (!(await deps().tokens.hit(`feedback_${uid}`, 10, 3_600_000))) throw new HttpsError('resource-exhausted', 'Too many messages. Try again later.');
  return sendUserFeedback(deps().db, uid, req.data);
}));

/** The optional reply email, asked after a message was sent. Shares the message rate limit. */
export const addFeedbackEmail = onCall(callableOpts, wrap(async (req) => {
  const uid = uidOf(req);
  if (!(await deps().tokens.hit(`feedback_${uid}`, 10, 3_600_000))) throw new HttpsError('resource-exhausted', 'Too many messages. Try again later.');
  return addUserFeedbackEmail(deps().db, uid, req.data);
}));

export const snoozeTopUserCard = onCall(callableOpts, wrap((req) => snoozeTopUserAsk(deps().db, uidOf(req))));

/** Notification settings and push token. Sending is off until the APNs key is uploaded and PUSH_ENABLED is on. */
export const setPushSettings = onCall(callableOpts, wrap((req) => savePushSettings(deps().db, uidOf(req), req.data)));

export const setCategories = onCall(callableOpts, wrap((req) => {
  const d = deps();
  return account.setCategories(d.db, { meta: d.meta, data: d.data }, uidOf(req), (req.data as { categories?: unknown })?.categories);
}));

export const setRaceGoal = onCall(callableOpts, wrap((req) => account.setRaceGoal(deps().db, uidOf(req), req.data)));

export const batchExists = onCall(callableOpts, wrap(async (req) => {
  const uid = uidOf(req);
  const d = deps();
  return { exists: await account.batchExists({ meta: d.meta, incoming: d.incoming }, uid, (req.data as { batchId?: unknown })?.batchId) };
}));

export const disconnectProvider = onCall(callableOpts, wrap(async (req) => {
  await account.disconnect(deps().db, uidOf(req), parseProvider((req.data as { provider?: unknown })?.provider));
  return { ok: true };
}));

// ---- Final Surge planned workouts (docs/FINAL_SURGE.md) --------------------------------------

export const connectFinalSurge = onCall({ ...callableOpts, timeoutSeconds: 60 }, wrap((req) => {
  const uid = uidOf(req);
  return connectFS({ store: plans(), crypter: crypter(), client: new FinalSurgeClient(), hit: (k, l, w) => deps().tokens.hit(k, l, w), enqueueSync: (u) => enqueueFinalSurge(u) },
    uid, req.data, finalSurgeOffered(uid));
}));

export const disconnectFinalSurge = onCall(callableOpts, wrap((req) => disconnectFS(plans(), uidOf(req))));

export const setFinalSurgeSharing = onCall(callableOpts, wrap((req) => setFSSharing(plans(), uidOf(req), req.data)));

/** The only function that can decrypt a Final Surge login (it runs as FINAL_SURGE_SA). One account per task. */
export const finalSurgeSyncTask = onTaskDispatched(
  { serviceAccount: FINAL_SURGE_SA, retryConfig: { maxAttempts: 2, minBackoffSeconds: 300 }, rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 1 }, memory: '256MiB', timeoutSeconds: 540 },
  async (req) => {
    const uid = (req.data as { uid?: unknown }).uid;
    if (typeof uid !== 'string' || !uid) return;
    const result = await syncUser({ store: plans(), crypter: new KmsCrypter(FINAL_SURGE_KMS_KEY.value(), kmsToken), client: new FinalSurgeClient() }, uid);
    // The first import of a long history continues in a couple of minutes instead of waiting for the schedule.
    if (result.outcome === 'more') await enqueueFinalSurge(uid, 120).catch(() => undefined);
  },
);

/** Every 3 hours: queues a sync for each Final Surge connection that is due (the queue spreads and caps them). */
export const finalSurgeSchedule = scheduled({ schedule: '41 */3 * * *', timeZone: 'UTC', memory: '256MiB', timeoutSeconds: 300 }, async () => {
  const now = Date.now();
  let uids: string[];
  try { uids = await plans().dueConnections(now, 2000); }
  catch (err) {
    // Right after the first deploy the Firestore index for this query may still be building.
    if ((err as { code?: number }).code === 9) { log.info('finalsurge schedule waiting for index', { job: 'finalSurgeSchedule' }); return; }
    throw err;
  }
  const slot = Math.floor(now / (3 * 3_600_000));
  let queued = 0;
  for (const uid of uids) {
    // Named per account and slot, so an overlapping run cannot queue the same account twice.
    try { await enqueueFinalSurge(uid, 0, `fs-${createHash('sha256').update(uid).digest('hex').slice(0, 24)}-${slot}`); queued++; }
    catch (err) { if ((err as { code?: string }).code !== 'functions/task-already-exists') log.warn('finalsurge problem', { job: 'finalSurgeSchedule', check: 'enqueue_failed', code: (err as { code?: string }).code ?? 'internal' }); }
  }
  log.info('finalsurge schedule', { job: 'finalSurgeSchedule', count: queued });
});

// ---- Intervals.icu planned workouts (docs/INTERVALS.md) ---------------------------------------

export const startIntervalsConnect = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return startICU({ store: icuStore(), config: { clientId: INTERVALS_CLIENT_ID.value(), clientSecret: '', redirectUri: INTERVALS_REDIRECT_URI.value() }, hit: (k, l, w) => deps().tokens.hit(k, l, w) },
    uid, intervalsOffered(uid), wellnessExportOffered(uid));
}));

export const intervalsConnectResult = onCall(callableOpts, wrap((req) => { const uid = uidOf(req); return icuConnectResult(icuStore(), uid, req.data, intervalsOffered(uid), wellnessExportOffered(uid)); }));

export const disconnectIntervals = onCall(callableOpts, wrap((req) => disconnectICU({ store: icuStore(), enqueueRevoke: (u) => enqueueIntervals(u) }, uidOf(req))));

export const setIntervalsSettings = onCall(callableOpts, wrap((req) => setICUSettings(icuStore(), uidOf(req), req.data)));

export const setIntervalsWellness = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return setICUWellness({ store: icuStore(), enqueueSync: (u) => enqueueIntervals(u) }, uid, req.data, wellnessExportOffered(uid));
}));

/** Sends one workout (a FIT file the phone built) to the person's Intervals.icu. Runs as the only identity that can decrypt its token. */
export const intervalsUpload = onCall({ ...callableOpts, serviceAccount: INTERVALS_SA, memory: '1GiB', timeoutSeconds: 60, maxInstances: 10 }, wrap(async (req) => {
  const d = deps();
  return relayIntervalsUpload({
    store: icuStore(), crypter: icuCrypter(), client: new IntervalsClient(), now: Date.now,
    lookup: new SyncedWorkoutLookup((u) => ({ uid: u, meta: d.meta, data: d.data, now: Date.now, tz: 'UTC' })),
  }, uidOf(req), req.data);
}));

/** Intervals.icu sends the browser here after the athlete approves or declines (hosting: /connect/intervals/callback). */
export const intervalsCallback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.status(405).end(); return; }
  let target = 'krok-connect://intervals?status=error';
  try {
    target = await handleIntervalsCallback({
      store: icuStore(), crypter: icuCrypter(), client: new IntervalsClient(), enqueueSync: (u) => enqueueIntervals(u),
      config: { clientId: INTERVALS_CLIENT_ID.value(), clientSecret: await icuClientSecret(), redirectUri: INTERVALS_REDIRECT_URI.value() },
    }, req.query as Record<string, unknown>);
  } catch (err) {
    log.warn('intervals problem', { job: 'intervalsCallback', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, target);
});

/** The only function that can decrypt an Intervals.icu token (it runs as INTERVALS_SA): syncs one account, or revokes after a disconnect. */
export const intervalsSyncTask = onTaskDispatched(
  { serviceAccount: INTERVALS_SA, retryConfig: { maxAttempts: 3, minBackoffSeconds: 300 }, rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 1 }, memory: '1GiB', timeoutSeconds: 540 },
  async (req) => {
    const uid = (req.data as { uid?: unknown }).uid;
    if (typeof uid !== 'string' || !uid) return;
    const d = { store: icuStore(), crypter: new KmsCrypter(INTERVALS_KMS_KEY.value(), kmsToken, fetch, 'krok-intervals'), client: new IntervalsClient() };
    const token = (req.data as { token?: unknown }).token;
    if (typeof token === 'string') {
      // Account deletion: the connection is already gone; revoke the token it handed over.
      if ((await revokeIntervalsToken(d, uid, token, req.retryCount >= 2)) === 'retry') throw new Error('Intervals.icu revoke will be retried.');
      return;
    }
    const conn = await d.store.getConnection(uid);
    if (conn?.status === 'disconnecting') {
      if ((await revokeIntervalsUser(d, uid)) === 'retry') throw new Error('Intervals.icu revoke will be retried.');
      return;
    }
    await syncIntervalsUser(d, uid);
    if (wellnessExportOffered(uid)) {
      const appDeps = deps();
      await syncIntervalsWellness({
        ...d,
        getUserTz: async (u) => (await appDeps.meta.getUser(u))?.tz ?? 'UTC',
        readRecentDaily: async (u, fromDay, toDay, tz): Promise<DailyMetricRow[]> => {
          const startMs = Date.parse(`${fromDay}T00:00:00Z`) - 86_400_000;
          const endMs = Date.parse(`${toDay}T00:00:00Z`) + 2 * 86_400_000;
          return withDuck(async (c, dir) => {
            const { byDay } = await dailyMaps(c, dir, { uid: u, meta: appDeps.meta, data: appDeps.data, now: Date.now, tz }, new Set(['core']), startMs, endMs, fromDay, toDay);
            const out: DailyMetricRow[] = [];
            for (const [day, raw] of byDay) {
              const m: Record<string, number> = {};
              for (const [k, v] of Object.entries(raw)) if (typeof v === 'number' && Number.isFinite(v)) m[k] = v;
              out.push({ day, m });
            }
            return out.sort((a, b) => a.day.localeCompare(b.day));
          }, { memoryLimit: '384MB' });
        },
      }, uid, true);
    }
  },
);

/** Every 3 hours: queues a sync (or a pending revoke) for each Intervals.icu connection that is due. */
export const intervalsSchedule = scheduled({ schedule: '23 */3 * * *', timeZone: 'UTC', memory: '256MiB', timeoutSeconds: 300 }, async () => {
  const now = Date.now();
  let uids: string[];
  try { uids = await icuStore().dueConnections(now, 2000); }
  catch (err) {
    if ((err as { code?: number }).code === 9) { log.info('intervals schedule waiting for index', { job: 'intervalsSchedule' }); return; }
    throw err;
  }
  const slot = Math.floor(now / (3 * 3_600_000));
  let queued = 0;
  for (const uid of uids) {
    try { await enqueueIntervals(uid, 0, `icu-${createHash('sha256').update(uid).digest('hex').slice(0, 24)}-${slot}`); queued++; }
    catch (err) { if ((err as { code?: string }).code !== 'functions/task-already-exists') log.warn('intervals problem', { job: 'intervalsSchedule', check: 'enqueue_failed', code: (err as { code?: string }).code ?? 'internal' }); }
  }
  log.info('intervals schedule', { job: 'intervalsSchedule', count: queued });
});

// ---- Polar AccessLink data-in (docs/integrations/plans/polar.md) ----------------------------

export const startPolarConnect = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  const v4ClientId = POLAR_CLIENT_ID.value();
  const v3ClientId = POLAR_V3_CLIENT_ID.value() || v4ClientId;
  return startPL(
    { store: polarStore(), config: { v4ClientId, v3ClientId, redirectUri: POLAR_REDIRECT_URI.value() }, hit: (k, l, w) => deps().tokens.hit(k, l, w) },
    uid, req.data, polarOffered(uid),
  );
}));

export const polarConnectResult = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return plConnectResult(polarStore(), uid, req.data, polarOffered(uid));
}));

export const disconnectPolar = onCall(callableOpts, wrap((req) => {
  const d = deps();
  return disconnectPL({ store: polarStore(), sources: { meta: d.meta, data: d.data }, enqueueRevoke: (u) => enqueuePolar(u) }, uidOf(req));
}));

/** Polar sends the browser here after v4 or v3 approval/decline (hosting: /connect/polar/callback). */
export const polarCallback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.status(405).end(); return; }
  let target = 'krok-connect://polar?status=error';
  try {
    target = await handlePolarCallback({
      store: polarStore(), crypter: polarCrypter(), client: new PolarClient(),
      enqueueSync: (u) => enqueuePolar(u),
      config: await polarConfig('polarCallback'),
    }, req.query as Record<string, unknown>);
  } catch (err) {
    log.warn('polar problem', { job: 'polarCallback', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, target);
});

/** Polar AccessLink v3 webhook receiver (hosting: /connect/polar/webhook). */
export const polarWebhook = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 15 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).end(); return; }
  try {
    const secret = await readPolarSecret('polar-webhook-secret', 'polarWebhook', false);
    const rawBody = Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {}), 'utf8');
    const out = await handlePolarWebhook(
      { store: polarStore(), secret, enqueueSync: (u) => enqueuePolar(u) },
      req.headers,
      rawBody,
    );
    res.status(out.status).send(out.body);
  } catch (err) {
    log.warn('polar problem', { job: 'polarWebhook', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
    res.status(500).send('error');
  }
});

/** The only function that can decrypt Polar tokens (runs as POLAR_SA): syncs one account or revokes after disconnect. */
export const polarSyncTask = onTaskDispatched(
  { serviceAccount: POLAR_SA, retryConfig: { maxAttempts: 3, minBackoffSeconds: 300 }, rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 1 }, memory: '512MiB', timeoutSeconds: 540 },
  async (req) => {
    const payload = req.data as { uid?: unknown; revokeTokens?: { v4Token?: string | null; v3Token?: string | null } };
    const uid = payload.uid;
    if (typeof uid !== 'string' || !uid) return;
    const d = deps();
    const cfg = await polarConfig('polarSyncTask');
    const syncDeps = {
      store: polarStore(),
      sources: { meta: d.meta, data: d.data, now: Date.now },
      crypter: new KmsCrypter(POLAR_KMS_KEY.value(), kmsToken, fetch, 'krok-polar'),
      client: new PolarClient(),
      config: cfg,
      enqueueBackfill: (u: string) => enqueuePolar(u, 30),
    };
    if (payload.revokeTokens && (payload.revokeTokens.v4Token || payload.revokeTokens.v3Token)) {
      await revokePolarTokens(syncDeps, uid, payload.revokeTokens);
      return;
    }
    const conn = await syncDeps.store.getConnection(uid);
    if (conn?.status === 'disconnecting') {
      if ((await revokePolarUser(syncDeps, uid)) === 'retry') throw new Error('Polar revoke will be retried.');
      return;
    }
    await syncPolarUser(syncDeps, uid);
  },
);

/** Every 3 hours: queues a sync (or pending revoke) for each Polar connection that is due. */
export const polarSchedule = scheduled({ schedule: '17 */3 * * *', timeZone: 'UTC', memory: '256MiB', timeoutSeconds: 300 }, async () => {
  const now = Date.now();
  let uids: string[];
  try { uids = await polarStore().dueConnections(now, 2000); }
  catch (err) {
    if ((err as { code?: number }).code === 9) { log.info('polar schedule waiting for index', { job: 'polarSchedule' }); return; }
    throw err;
  }
  const slot = Math.floor(now / (3 * 3_600_000));
  let queued = 0;
  for (const uid of uids) {
    try { await enqueuePolar(uid, 0, `polar-${createHash('sha256').update(uid).digest('hex').slice(0, 24)}-${slot}`); queued++; }
    catch (err) { if ((err as { code?: string }).code !== 'functions/task-already-exists') log.warn('polar problem', { job: 'polarSchedule', check: 'enqueue_failed', code: (err as { code?: string }).code ?? 'internal' }); }
  }
  log.info('polar schedule', { job: 'polarSchedule', count: queued });
});

// ---- Concept2 Logbook workouts (docs/integrations/plans/concept2.md) --------------------------

export const startConcept2Connect = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return startC2(
    {
      store: c2Store(),
      config: { clientId: CONCEPT2_CLIENT_ID.value(), clientSecret: '', redirectUri: CONCEPT2_REDIRECT_URI.value() },
      hit: (k, l, w) => deps().tokens.hit(k, l, w),
    },
    uid,
    concept2Offered(uid),
  );
}));

export const concept2ConnectResult = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return c2ConnectResult(c2Store(), uid, req.data, concept2Offered(uid));
}));

export const disconnectConcept2 = onCall(callableOpts, wrap((req) => {
  const d = deps();
  return disconnectC2({ store: c2Store(), sources: { meta: d.meta, data: d.data } }, uidOf(req));
}));

/** Concept2 sends the browser here after the user approves or declines (hosting: /connect/concept2/callback). */
export const concept2Callback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.status(405).end(); return; }
  let target = 'krok-connect://concept2?status=error';
  try {
    const d = deps();
    target = await handleConcept2Callback({
      store: c2Store(),
      sources: { meta: d.meta, data: d.data },
      crypter: c2Crypter(),
      client: new Concept2Client(),
      enqueueSync: (u) => enqueueConcept2(u),
      config: {
        clientId: CONCEPT2_CLIENT_ID.value(),
        clientSecret: await c2ClientSecret('concept2Callback'),
        redirectUri: CONCEPT2_REDIRECT_URI.value(),
      },
    }, req.query as Record<string, unknown>);
  } catch (err) {
    log.warn('concept2 problem', { job: 'concept2Callback', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, target);
});

/** The only function that can decrypt Concept2 tokens (runs as CONCEPT2_SA): syncs one account's Logbook results. */
export const concept2SyncTask = onTaskDispatched(
  {
    serviceAccount: CONCEPT2_SA,
    retryConfig: { maxAttempts: 3, minBackoffSeconds: 300 },
    rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 1 },
    memory: '1GiB',
    timeoutSeconds: 540,
  },
  async (req) => {
    const uid = (req.data as { uid?: unknown }).uid;
    if (typeof uid !== 'string' || !uid) return;
    const d = deps();
    await syncConcept2User({
      store: c2Store(),
      sources: { meta: d.meta, data: d.data, now: Date.now },
      crypter: new KmsCrypter(CONCEPT2_KMS_KEY.value(), kmsToken, fetch, 'krok-concept2'),
      client: new Concept2Client(),
      clientId: CONCEPT2_CLIENT_ID.value(),
      clientSecret: await c2ClientSecret('concept2SyncTask'),
    }, uid);
  },
);

/** Every 3 hours: queues a sync for each Concept2 connection that is due. */
export const concept2Schedule = scheduled({ schedule: '41 */3 * * *', timeZone: 'UTC', memory: '256MiB', timeoutSeconds: 300 }, async () => {
  const now = Date.now();
  let uids: string[];
  try { uids = await c2Store().dueConnections(now, 2000); }
  catch (err) {
    if ((err as { code?: number }).code === 9) { log.info('concept2 schedule waiting for index', { job: 'concept2Schedule' }); return; }
    throw err;
  }
  const slot = Math.floor(now / (3 * 3_600_000));
  let queued = 0;
  for (const uid of uids) {
    try { await enqueueConcept2(uid, 0, `c2-${createHash('sha256').update(uid).digest('hex').slice(0, 24)}-${slot}`); queued++; }
    catch (err) {
      if ((err as { code?: string }).code !== 'functions/task-already-exists') {
        log.warn('concept2 problem', { job: 'concept2Schedule', check: 'enqueue_failed', code: (err as { code?: string }).code ?? 'internal' });
      }
    }
  }
  log.info('concept2 schedule', { job: 'concept2Schedule', count: queued });
});

// ---- Lyfta strength workouts (docs/integrations/plans/lyfta.md) ------------------------------

export const startLyftaConnect = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return startLY({
    store: lyftaStore(),
    config: { clientId: LYFTA_CLIENT_ID.value(), redirectUri: LYFTA_REDIRECT_URI.value() },
    hit: (k, l, w) => deps().tokens.hit(k, l, w),
  }, uid, lyftaOffered(uid));
}));

export const lyftaConnectResult = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return lyConnectResult(lyftaStore(), uid, req.data, lyftaOffered(uid));
}));

export const disconnectLyfta = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  const d = deps();
  return disconnectLY({
    store: lyftaStore(),
    sources: { meta: d.meta, data: d.data },
    enqueueRevokeToken: (u, tokens) => getFunctions().taskQueue(LYFTA_QUEUE).enqueue({ uid: u, revokeTokens: tokens }),
  }, uid);
}));

/** Lyfta sends the browser here after the user approves or declines (hosting: /connect/lyfta/callback). */
export const lyftaCallback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.status(405).end(); return; }
  let target = 'krok-connect://lyfta?status=error';
  try {
    const d = deps();
    target = await handleLyftaCallback({
      store: lyftaStore(),
      crypter: lyftaCrypter(),
      client: new LyftaClient(),
      enqueueSync: (u) => enqueueLyfta(u),
      purgeOld: (u, oldVersion) => purgeProvider({ meta: d.meta, data: d.data }, u, 'lyfta', oldVersion),
      config: { clientId: LYFTA_CLIENT_ID.value(), clientSecret: await lyftaClientSecret(), redirectUri: LYFTA_REDIRECT_URI.value() },
    }, req.query as Record<string, unknown>);
  } catch (err) {
    log.warn('lyfta problem', { job: 'lyftaCallback', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, target);
});

/** The only function that can decrypt a Lyfta token (runs as LYFTA_SA): syncs one account or revokes on disconnect/delete. */
export const lyftaSyncTask = onTaskDispatched(
  { serviceAccount: LYFTA_SA, retryConfig: { maxAttempts: 3, minBackoffSeconds: 300 }, rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 1 }, memory: '512MiB', timeoutSeconds: 540 },
  async (req) => {
    const uid = (req.data as { uid?: unknown }).uid;
    if (typeof uid !== 'string' || !uid) return;
    const d = deps();
    const config = { clientId: LYFTA_CLIENT_ID.value(), clientSecret: await lyftaClientSecret(), redirectUri: LYFTA_REDIRECT_URI.value() };
    const crypterInst = new KmsCrypter(LYFTA_KMS_KEY.value(), kmsToken, fetch, 'krok:lyfta:token:v1');
    const client = new LyftaClient();
    const revokeTokens = (req.data as { revokeTokens?: unknown }).revokeTokens;
    if (typeof revokeTokens === 'string') {
      await revokeLyftaToken({ crypter: crypterInst, client, config }, uid, revokeTokens);
      return;
    }
    await syncLyftaUser({ store: lyftaStore(), sources: { meta: d.meta, data: d.data, now: Date.now }, crypter: crypterInst, client, config }, uid);
  },
);

/** Every 3 hours: queues a sync for each Lyfta connection that is due. */
export const lyftaSchedule = scheduled({ schedule: '53 */3 * * *', timeZone: 'UTC', memory: '256MiB', timeoutSeconds: 300 }, async () => {
  const now = Date.now();
  let uids: string[];
  try { uids = await lyftaStore().dueConnections(now, 2000); }
  catch (err) {
    if ((err as { code?: number }).code === 9) { log.info('lyfta schedule waiting for index', { job: 'lyftaSchedule' }); return; }
    throw err;
  }
  const slot = Math.floor(now / (3 * 3_600_000));
  let queued = 0;
  for (const uid of uids) {
    try { await enqueueLyfta(uid, 0, `ly-${createHash('sha256').update(uid).digest('hex').slice(0, 24)}-${slot}`); queued++; }
    catch (err) { if ((err as { code?: string }).code !== 'functions/task-already-exists') log.warn('lyfta problem', { job: 'lyftaSchedule', check: 'enqueue_failed', code: (err as { code?: string }).code ?? 'internal' }); }
  }
  log.info('lyfta schedule', { job: 'lyftaSchedule', count: queued });
});

// ---- Withings body composition, sleep, activity and workouts (docs/integrations/plans/withings.md) --

export const startWithingsConnect = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return startWT(
    {
      store: wtStore(),
      config: { clientId: WITHINGS_CLIENT_ID.value(), clientSecret: '', redirectUri: WITHINGS_REDIRECT_URI.value() },
      hit: (k, l, w) => deps().tokens.hit(k, l, w),
    },
    uid,
    withingsOffered(uid),
  );
}));

export const withingsConnectResult = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return wtConnectResult(wtStore(), uid, req.data, withingsOffered(uid));
}));

export const disconnectWithings = onCall(callableOpts, wrap((req) => {
  const d = deps();
  return disconnectWT({
    store: wtStore(),
    sources: { meta: d.meta, data: d.data },
    enqueueRevoke: (u) => enqueueWithings({ uid: u, revoke: true }),
  }, uidOf(req));
}));

/** Withings sends the browser here after the user approves or declines (hosting: /connect/withings/callback). */
export const withingsCallback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.status(405).end(); return; }
  let target = 'krok-connect://withings?status=error';
  try {
    const d = deps();
    target = await handleWithingsCallback({
      store: wtStore(),
      sources: { meta: d.meta, data: d.data },
      crypter: wtCrypter(),
      client: new WithingsClient(),
      enqueueSync: (u) => enqueueWithings({ uid: u }),
      config: {
        clientId: WITHINGS_CLIENT_ID.value(),
        clientSecret: await wtClientSecret('withingsCallback'),
        redirectUri: WITHINGS_REDIRECT_URI.value(),
      },
    }, req.query as Record<string, unknown>);
  } catch (err) {
    log.warn('withings problem', { job: 'withingsCallback', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, target);
});

/** The only function that can decrypt Withings tokens (runs as WITHINGS_SA): syncs or revokes one account. */
export const withingsSyncTask = onTaskDispatched(
  {
    serviceAccount: WITHINGS_SA,
    retryConfig: { maxAttempts: 5, minBackoffSeconds: 300 },
    rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 1 },
    memory: '1GiB',
    timeoutSeconds: 540,
  },
  async (req) => {
    const data = req.data as { uid?: unknown; revoke?: unknown; revokeTokens?: unknown };
    const uid = data.uid;
    if (typeof uid !== 'string' || !uid) return;
    const crypter = new KmsCrypter(WITHINGS_KMS_KEY.value(), kmsToken, fetch, 'krok-withings');
    const client = new WithingsClient();
    const clientId = WITHINGS_CLIENT_ID.value();
    const clientSecret = await wtClientSecret('withingsSyncTask');
    if (typeof data.revokeTokens === 'string' && data.revokeTokens) {
      const retryCount = Number(req.retryCount ?? 0);
      const outcome = await revokeWithingsToken({ crypter, client, clientId, clientSecret }, uid, data.revokeTokens, retryCount >= 4);
      if (outcome === 'retry') throw new Error('withings revoke retry');
      return;
    }
    const d = deps();
    const syncDeps = {
      store: wtStore(),
      sources: { meta: d.meta, data: d.data, now: Date.now },
      crypter,
      client,
      clientId,
      clientSecret,
    };
    if (data.revoke === true) {
      const outcome = await revokeWithingsUser(syncDeps, uid);
      if (outcome === 'retry') throw new Error('withings revoke retry');
      return;
    }
    await syncWithingsUser(syncDeps, uid);
  },
);

/** Every 3 hours: queues a sync for each Withings connection that is due. */
export const withingsSchedule = scheduled({ schedule: '58 */3 * * *', timeZone: 'UTC', memory: '256MiB', timeoutSeconds: 300 }, async () => {
  const now = Date.now();
  let uids: string[];
  try { uids = await wtStore().dueConnections(now, 2000); }
  catch (err) {
    if ((err as { code?: number }).code === 9) { log.info('withings schedule waiting for index', { job: 'withingsSchedule' }); return; }
    throw err;
  }
  const slot = Math.floor(now / (3 * 3_600_000));
  let queued = 0;
  for (const uid of uids) {
    try { await enqueueWithings({ uid }, 0, `wt-${createHash('sha256').update(uid).digest('hex').slice(0, 24)}-${slot}`); queued++; }
    catch (err) {
      if ((err as { code?: string }).code !== 'functions/task-already-exists') {
        log.warn('withings problem', { job: 'withingsSchedule', check: 'enqueue_failed', code: (err as { code?: string }).code ?? 'internal' });
      }
    }
  }
  log.info('withings schedule', { job: 'withingsSchedule', count: queued });
});

// ---- Wahoo rides, power and zones (docs/integrations/plans/wahoo.md) ------------------------------

export const startWahooConnect = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return startWH(
    {
      store: whStore(),
      config: { clientId: WAHOO_CLIENT_ID.value(), clientSecret: '', redirectUri: WAHOO_REDIRECT_URI.value() },
      hit: (k, l, w) => deps().tokens.hit(k, l, w),
    },
    uid,
    wahooOffered(uid),
  );
}));

export const wahooConnectResult = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return whConnectResult(whStore(), uid, req.data, wahooOffered(uid));
}));

export const disconnectWahoo = onCall(callableOpts, wrap((req) => {
  const d = deps();
  return disconnectWH({
    store: whStore(),
    sources: { meta: d.meta, data: d.data },
    enqueueRevoke: (u, disconnectVersion) => enqueueWahoo({ uid: u, disconnectVersion }),
  }, uidOf(req));
}));

/** Wahoo sends the browser here after the user approves or declines (hosting: /connect/wahoo/callback). */
export const wahooCallback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.status(405).end(); return; }
  let target = 'krok-connect://wahoo?status=error';
  try {
    const d = deps();
    target = await handleWahooCallback({
      store: whStore(),
      sources: { meta: d.meta, data: d.data },
      crypter: whCrypter(),
      client: new WahooClient(),
      enqueueSync: (u) => enqueueWahoo({ uid: u }),
      config: {
        clientId: WAHOO_CLIENT_ID.value(),
        clientSecret: await whClientSecret('wahooCallback'),
        redirectUri: WAHOO_REDIRECT_URI.value(),
      },
    }, req.query as Record<string, unknown>);
  } catch (err) {
    log.warn('wahoo problem', { job: 'wahooCallback', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, target);
});

/** Wahoo sends workout_summary webhook notifications here (hosting: /connect/wahoo/webhook). */
export const wahooWebhook = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).end(); return; }
  try {
    const status = await handleWahooWebhook({
      store: whStore(),
      expectedToken: await whWebhookToken('wahooWebhook'),
      enqueueSync: (u) => enqueueWahoo({ uid: u }),
    }, req.body);
    res.status(status).json(status === 200 ? { ok: true } : { error: 'unauthorized' });
  } catch (err) {
    log.warn('wahoo problem', { job: 'wahooWebhook', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
    res.status(500).json({ error: 'internal' });
  }
});

/** The only function that can decrypt Wahoo tokens (runs as WAHOO_SA): syncs or revokes one account. */
export const wahooSyncTask = onTaskDispatched(
  {
    serviceAccount: WAHOO_SA,
    retryConfig: { maxAttempts: 5, minBackoffSeconds: 300 },
    rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 1 },
    memory: '1GiB',
    timeoutSeconds: 540,
  },
  async (req) => {
    const data = req.data as { uid?: unknown; disconnectVersion?: unknown; revokeTokens?: unknown };
    const uid = data.uid;
    if (typeof uid !== 'string' || !uid) return;
    const crypter = new KmsCrypter(WAHOO_KMS_KEY.value(), kmsToken, fetch, 'krok-wahoo');
    const client = new WahooClient();
    const clientId = WAHOO_CLIENT_ID.value();
    const clientSecret = await whClientSecret('wahooSyncTask');
    if (typeof data.revokeTokens === 'string' && data.revokeTokens) {
      const outcome = await revokeWahooToken({ crypter, client, clientId, clientSecret }, uid, data.revokeTokens);
      if (outcome === 'retry') throw new Error('wahoo revoke retry');
      return;
    }
    const d = deps();
    const syncDeps = {
      store: whStore(),
      sources: { meta: d.meta, data: d.data, now: Date.now },
      crypter,
      client,
      clientId,
      clientSecret,
    };
    if (typeof data.disconnectVersion === 'number' && Number.isInteger(data.disconnectVersion)) {
      const outcome = await revokeWahooUser(syncDeps, uid, data.disconnectVersion);
      if (outcome === 'retry') throw new Error('wahoo revoke retry');
      return;
    }
    await syncWahooUser(syncDeps, uid);
  },
);

/** Every 3 hours: queues a sync for each Wahoo connection that is due. */
export const wahooSchedule = scheduled({ schedule: '14 */3 * * *', timeZone: 'UTC', memory: '256MiB', timeoutSeconds: 300 }, async () => {
  const now = Date.now();
  let uids: string[];
  try { uids = await whStore().dueConnections(now, 2000); }
  catch (err) {
    if ((err as { code?: number }).code === 9) { log.info('wahoo schedule waiting for index', { job: 'wahooSchedule' }); return; }
    throw err;
  }
  const slot = Math.floor(now / (3 * 3_600_000));
  let queued = 0;
  for (const uid of uids) {
    try { await enqueueWahoo({ uid }, 0, `wh-${createHash('sha256').update(uid).digest('hex').slice(0, 24)}-${slot}`); queued++; }
    catch (err) {
      if ((err as { code?: string }).code !== 'functions/task-already-exists') {
        log.warn('wahoo problem', { job: 'wahooSchedule', check: 'enqueue_failed', code: (err as { code?: string }).code ?? 'internal' });
      }
    }
  }
  log.info('wahoo schedule', { job: 'wahooSchedule', count: queued });
});

// ---- Suunto Cloud API data-in (docs/integrations/plans/suunto.md) ------------------------------

export const startSuuntoConnect = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return startSU(
    {
      store: suStore(),
      config: { clientId: SUUNTO_CLIENT_ID.value(), clientSecret: '', redirectUri: SUUNTO_REDIRECT_URI.value() },
      hit: (k, l, w) => deps().tokens.hit(k, l, w),
    },
    uid,
    suuntoOffered(uid),
  );
}));

export const suuntoConnectResult = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return suConnectResult(suStore(), uid, req.data, suuntoOffered(uid));
}));

export const disconnectSuunto = onCall(callableOpts, wrap((req) => {
  const d = deps();
  return disconnectSU({
    store: suStore(),
    sources: { meta: d.meta, data: d.data, now: Date.now },
    enqueueRevoke: (u, disconnectVersion) => enqueueSuunto({ uid: u, disconnectVersion }),
  }, uidOf(req));
}));

/** Suunto sends the browser here after approval or denial (hosting: /connect/suunto/callback). */
export const suuntoCallback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.status(405).end(); return; }
  let status: 'ok' | 'denied' | 'error' = 'error';
  try {
    const d = deps();
    status = await handleSuuntoCallback({
      store: suStore(),
      sources: { meta: d.meta, data: d.data, now: Date.now },
      crypter: suCrypter(),
      client: new SuuntoClient(),
      enqueueSync: (u) => enqueueSuunto({ uid: u }),
      config: {
        clientId: SUUNTO_CLIENT_ID.value(),
        clientSecret: await suClientSecret('suuntoCallback'),
        redirectUri: SUUNTO_REDIRECT_URI.value(),
      },
    }, req.query as Record<string, unknown>);
  } catch (err) {
    log.warn('suunto problem', { job: 'suuntoCallback', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, `krok-connect://suunto?status=${status}`);
});

/** Suunto sends signed webhook notifications here (hosting: /connect/suunto/webhook). */
export const suuntoWebhook = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 15 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).end(); return; }
  try {
    const secret = await suWebhookSecret('suuntoWebhook');
    const rawBody = Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(typeof req.body === 'string' ? req.body : '', 'utf8');
    const out = await handleSuuntoWebhook({
      store: suStore(),
      secret,
      enqueueSync: (u) => enqueueSuunto({ uid: u }),
    }, req.headers, rawBody);
    res.status(out.status).json(out.status === 200 ? { ok: true } : { error: out.body });
  } catch (err) {
    log.warn('suunto problem', { job: 'suuntoWebhook', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
    res.status(500).json({ error: 'internal' });
  }
});

/** The only function that can decrypt Suunto tokens (runs as SUUNTO_SA): syncs or revokes one account. */
export const suuntoSyncTask = onTaskDispatched(
  {
    serviceAccount: SUUNTO_SA,
    retryConfig: { maxAttempts: 5, minBackoffSeconds: 300 },
    rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 1 },
    memory: '1GiB',
    timeoutSeconds: 540,
  },
  async (req) => {
    const data = req.data as { uid?: unknown; disconnectVersion?: unknown; revokeTokens?: unknown };
    const uid = data.uid;
    if (typeof uid !== 'string' || !uid) return;
    const crypter = new KmsCrypter(SUUNTO_KMS_KEY.value(), kmsToken, fetch, 'krok-suunto');
    const client = new SuuntoClient();
    const clientId = SUUNTO_CLIENT_ID.value();
    const clientSecret = await suClientSecret('suuntoSyncTask');
    if (typeof data.revokeTokens === 'string' && data.revokeTokens) {
      const outcome = await revokeSuuntoToken({ crypter, client, clientId, clientSecret }, uid, data.revokeTokens);
      if (outcome === 'retry') throw new Error('suunto revoke retry');
      return;
    }
    const d = deps();
    const syncDeps = {
      store: suStore(),
      sources: { meta: d.meta, data: d.data, now: Date.now },
      crypter,
      client,
      clientId,
      clientSecret,
      subscriptionKey: await suSubscriptionKey('suuntoSyncTask'),
    };
    if (typeof data.disconnectVersion === 'number' && Number.isInteger(data.disconnectVersion)) {
      const outcome = await revokeSuuntoUser(syncDeps, uid, data.disconnectVersion);
      if (outcome === 'retry') throw new Error('suunto revoke retry');
      return;
    }
    await syncSuuntoUser(syncDeps, uid);
  },
);

/** Every 3 hours: queues a sync for each Suunto connection that is due. */
export const suuntoSchedule = scheduled({ schedule: '31 */3 * * *', timeZone: 'UTC', memory: '256MiB', timeoutSeconds: 300 }, async () => {
  const now = Date.now();
  let uids: string[];
  try { uids = await suStore().dueConnections(now, 2000); }
  catch (err) {
    if ((err as { code?: number }).code === 9) { log.info('suunto schedule waiting for index', { job: 'suuntoSchedule' }); return; }
    throw err;
  }
  const slot = Math.floor(now / (3 * 3_600_000));
  let queued = 0;
  for (const uid of uids) {
    try { await enqueueSuunto({ uid }, 0, `su-${createHash('sha256').update(uid).digest('hex').slice(0, 24)}-${slot}`); queued++; }
    catch (err) {
      if ((err as { code?: string }).code !== 'functions/task-already-exists') {
        log.warn('suunto problem', { job: 'suuntoSchedule', check: 'enqueue_failed', code: (err as { code?: string }).code ?? 'internal' });
      }
    }
  }
  log.info('suunto schedule', { job: 'suuntoSchedule', count: queued });
});

// ---- Garmin Connect export-ZIP on-device importer (docs/integrations/plans/garmin-export-zip.md) ----

export const startGarminImport = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return startGMN(gmnDeps(), uid, garminExportOffered(uid));
}));

export const uploadGarminExportBatch = onCall({ ...callableOpts, memory: '512MiB', timeoutSeconds: 120 }, wrap((req) => {
  const uid = uidOf(req);
  return uploadGMN(gmnDeps(), uid, req.data, garminExportOffered(uid));
}));

export const finishGarminImport = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return finishGMN(gmnDeps(), uid, req.data, garminExportOffered(uid));
}));

export const disconnectGarmin = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return disconnectGMN(gmnDeps(), uid);
}));

// ---- Strava push (docs/STRAVA.md) ----------------------------------------------------------

export const stravaConnectStart = onCall(callableOpts, wrap(async (req) => {
  const uid = uidOf(req);
  const athleteCap = Number(STRAVA_ATHLETE_CAP.value()) || 10;
  return startStravaConnect({ store: stravaStore(), client: await stravaClient(false), userGeneration, hit: (k, l, w) => deps().tokens.hit(k, l, w),
    redirectUri: stravaRedirectUri(), athleteCap }, uid, stravaOffered(uid));
}));

/** Strava sends the athlete's browser here after they approve; it always ends on the app's own link. */
export const stravaCallback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30, maxInstances: 5 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  let redirect = 'krok-strava://done?status=error';
  try {
    const out = await handleStravaCallback({ store: stravaStore(), client: await stravaClient(true), crypter: stravaCrypter() }, req.query as Record<string, unknown>);
    redirect = out.redirect;
  } catch (err) {
    log.warn('strava problem', { check: 'callback_failed', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, redirect);
});

export const setStravaSettings = onCall(callableOpts, wrap((req) => setSVSettings(stravaStore(), uidOf(req), req.data)));

export const disconnectStrava = onCall(callableOpts, wrap((req) => disconnectSV(stravaStore(), uidOf(req), enqueueStravaRevoke)));

/** The phone hands over a FIT file it built; runs as STRAVA_SA (decrypts tokens) and reads the synced workout. */
export const stravaUpload = onCall({ ...callableOpts, serviceAccount: STRAVA_SA, memory: '1GiB', timeoutSeconds: 60, maxInstances: 10 }, wrap(async (req) => {
  const uid = uidOf(req);
  if (!stravaOffered(uid)) throw new AccountError('failed-precondition', 'Strava is not available yet.');
  const d = deps();
  return relayUpload({
    store: stravaStore(), crypter: stravaCrypter(), client: await stravaClient(true), userGeneration, now: Date.now,
    lookup: new SyncedWorkoutLookup((u) => ({ uid: u, meta: d.meta, data: d.data, now: Date.now, tz: 'UTC' })),
    enqueuePoll: (u, w, g, delay) => enqueueStravaPoll(u, w, g, delay, 0),
    record: async (u, name, fields) => { await recordAnalyticsEvent(d.db, u, { name, ...fields }, Date.now(), {}, { server: true }); },
  }, uid, req.data);
}));

export const stravaPollTask = onTaskDispatched(
  { serviceAccount: STRAVA_SA, retryConfig: { maxAttempts: 3, minBackoffSeconds: 60 }, rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 2 }, memory: '256MiB', timeoutSeconds: 60 },
  async (req) => {
    const { uid, workoutId, connGen, attempt } = req.data as { uid?: unknown; workoutId?: unknown; connGen?: unknown; attempt?: unknown };
    if (typeof uid !== 'string' || typeof workoutId !== 'string' || typeof connGen !== 'number' || typeof attempt !== 'number') return;
    await pollUpload({
      store: stravaStore(), crypter: stravaCrypter(), client: await stravaClient(true), userGeneration, now: Date.now,
      enqueuePoll: (u, w, g) => enqueueStravaPoll(u, w, g, POLL_BACKOFF_S[attempt + 1] ?? 60, attempt + 1),
    }, uid, workoutId, connGen, attempt);
  },
);

/** Revokes KROK at Strava after a disconnect or account deletion; retried for about a day. */
export const stravaRevokeTask = onTaskDispatched(
  { serviceAccount: STRAVA_SA, retryConfig: { maxAttempts: 12, minBackoffSeconds: 60, maxBackoffSeconds: 7200 }, rateLimits: { maxConcurrentDispatches: 2 }, memory: '256MiB', timeoutSeconds: 60 },
  async (req) => {
    const { uid, tokens } = req.data as { uid?: unknown; tokens?: unknown };
    if (typeof uid !== 'string' || typeof tokens !== 'string') return;
    await revokeStrava({ client: await stravaClient(true), crypter: stravaCrypter() }, uid, tokens);
  },
);

/**
 * Strava's webhook (strava/deauth.ts): answers the subscription check, and queues a check when Strava says an athlete
 * removed KROK. Always answers quickly (Strava waits 2 seconds); nothing from the request is logged.
 */
export const stravaWebhook = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 10, maxInstances: 3 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (req.method === 'GET') {
    const token = STRAVA_WEBHOOK_TOKEN.value();
    const challenge = token ? answerValidation(req.query as Record<string, unknown>, token) : null;
    if (!challenge) { res.status(403).end(); return; }
    res.status(200).json({ 'hub.challenge': challenge });
    return;
  }
  if (req.method !== 'POST') { res.status(405).end(); return; }
  const athleteKey = readDeauthEvent(req.body);
  if (athleteKey) {
    // One check per athlete per 10 minutes, however often the notice arrives.
    const id = `sd-${createHash('sha256').update(`${athleteKey}/${Math.floor(Date.now() / 600_000)}`).digest('hex').slice(0, 32)}`;
    try { await getFunctions().taskQueue(STRAVA_DEAUTH_QUEUE).enqueue({ athleteKey }, { id }); }
    catch (err) { if ((err as { code?: string }).code !== 'functions/task-already-exists') log.warn('strava problem', { check: 'deauth_enqueue_failed', code: (err as { code?: string }).code ?? 'internal' }); }
  }
  res.status(200).end();
});

/** Removes a connection Strava says the athlete removed, once Strava refuses its tokens; retried for about an hour. */
export const stravaDeauthTask = onTaskDispatched(
  { serviceAccount: STRAVA_SA, retryConfig: { maxAttempts: 6, minBackoffSeconds: 60, maxBackoffSeconds: 900 }, rateLimits: { maxConcurrentDispatches: 2, maxDispatchesPerSecond: 1 }, memory: '256MiB', timeoutSeconds: 120 },
  async (req) => {
    const { athleteKey } = req.data as { athleteKey?: unknown };
    if (typeof athleteKey !== 'string' || !/^[0-9a-f]{64}$/.test(athleteKey)) return;
    const d = deps();
    await handleDeauth({
      store: stravaStore(), userGeneration,
      tokens: { store: stravaStore(), crypter: stravaCrypter(), client: await stravaClient(true), now: Date.now },
      record: async (u, name, fields) => { await recordAnalyticsEvent(d.db, u, { name, ...fields }, Date.now(), {}, { server: true }); },
    }, athleteKey);
  },
);

export const stravaCleanup = scheduled({ schedule: '23 3 * * *', timeZone: 'UTC', memory: '256MiB', timeoutSeconds: 300 }, async () => {
  const n = await cleanUpDeliveries(stravaStore(), userGeneration, Date.now());
  if (n) log.info('strava cleanup', { job: 'stravaCleanup', count: n });
});

export const deleteAllData = onCall(callableOpts, wrap(async (req) => {
  const uid = uidOf(req);
  await beginDeletion(deps().db, uid);
  // Access is already cut off. If queueing the purge fails, the account must not stay half-deleted with
  // an error shown to the user: the sweep below finishes it within minutes.
  try {
    await getFunctions().taskQueue(`locations/${REGION}/functions/purgeUserTask`).enqueue({ uid });
  } catch (err) {
    log.error('purge enqueue failed; the sweep will finish the deletion', { code: (err as { code?: string }).code ?? 'internal' });
  }
  return { ok: true };
}));

export const purgeUserTask = onTaskDispatched(
  { retryConfig: { maxAttempts: 50, minBackoffSeconds: 60, maxBackoffSeconds: 3600 }, rateLimits: { maxConcurrentDispatches: 5 }, memory: '512MiB', timeoutSeconds: 540 },
  async (req) => {
    const uid = (req.data as { uid?: unknown }).uid;
    if (typeof uid !== 'string' || !uid) return;
    await purgeUserData(purgeDeps(), uid);
  },
);

// ---- Scheduled maintenance ------------------------------------------------------------------

export const sweepStuckDeletions = scheduled({ schedule: 'every 60 minutes', timeZone: 'UTC', memory: '512MiB', timeoutSeconds: 540 }, async () => {
  const res = await sweepDeletions(purgeDeps());
  if (res.purged || res.failed) log.info('deletion sweep', { job: 'sweepStuckDeletions', count: res.purged, failed: res.failed });
});

export const purgeInactive = scheduled({ schedule: 'every day 02:17', timeZone: 'UTC', memory: '512MiB', timeoutSeconds: 540 }, async () => {
  const d = deps();
  const cutoff = Date.now() - LIMITS.purgeAfterMs;
  const stale = await d.db.collection('users').where('lastVisibleAt', '<', cutoff).limit(500).get();
  const never = await d.db.collection('users').where('lastVisibleAt', '==', null).where('createdAt', '<', cutoff).limit(500).get();
  const queue = getFunctions().taskQueue(`locations/${REGION}/functions/purgeUserTask`);
  for (const doc of [...stale.docs, ...never.docs]) {
    if (doc.get('deleting') === true || isReviewerUid(doc.id)) continue;
    await beginDeletion(d.db, doc.id);
    await queue.enqueue({ uid: doc.id });
  }
  log.info('inactive purge scheduled', { job: 'purgeInactive', count: stale.size + never.size });
});

/** Deletes data of batch types that were removed from the product (glucose, medications, heart alerts, symptoms, mood). Drains itself; a no-op once nothing is left. */
export const purgeRetiredTypes = scheduled({ schedule: 'every day 04:11', timeZone: 'UTC', memory: '512MiB', timeoutSeconds: 540 }, async () => {
  const d = deps();
  const snap = await d.db.collectionGroup('types').where('type', 'in', [...RETIRED_TYPES]).limit(200).get();
  let n = 0;
  for (const doc of snap.docs) {
    const uid = doc.ref.parent.parent?.id;
    if (!uid) continue;
    await purgeRetiredType(d, uid, doc.get('type') as string);
    await stripRetiredCategories(d.db, uid);
    n++;
  }
  if (n) log.info('retired types purged', { job: 'purgeRetiredTypes', count: n });
});

export const compactFragmented = scheduled({ schedule: 'every 6 hours', timeZone: 'UTC', memory: '2GiB', timeoutSeconds: 540 }, async () => {
  const d = deps();
  const snap = await d.db.collectionGroup('types').where('fragmented', '==', true).limit(100).get();
  let n = 0;
  for (const doc of snap.docs) {
    const uid = doc.ref.parent.parent?.id;
    if (!uid) continue;
    n += await compactType(d, uid, doc.get('type') as string).catch(() => 0);
  }
  log.info('compaction run', { job: 'compactFragmented', count: n });
});

/**
 * Hourly: today is rewritten so usage numbers are at most an hour old (a few thousand reads); the 00:07 run also finishes yesterday.
 * At 03:07 UTC the last 40 days are rewritten (retention cohorts mature, funnel steps of older installs progress)
 * and yesterday's checks are reported: a problem that means lost data or a broken promise raises an alert.
 */
export const rollupProductAnalytics = scheduled({ schedule: '7 * * * *', timeZone: 'UTC', memory: '512MiB', timeoutSeconds: 540 }, async () => {
  const now = Date.now();
  const daily = new Date(now).getUTCHours() === 3;
  try {
    // Reinstall shares nobody claimed within a day are added first (see analytics/archive.ts).
    await releasePendingRestores(deps().db, now);
    const result = await rebuildAnalyticsRollups(deps().db, now, rollupWindowDays(new Date(now).getUTCHours()));
    log.info('analytics rollup', { job: 'rollupProductAnalytics', count: result.days, records: result.access + result.events + result.batches });
    if (daily) {
      const yesterday = result.rollups.at(-2), today = result.rollups.at(-1);
      const problems = new Set([...(yesterday?.checks ?? []), ...(today?.stored ? (today.checks ?? []).filter((c) => c === 'past_deletion_date') : [])]);
      for (const check of problems) if (ALERT_CHECKS.has(check)) log.warn('analytics problem', { job: 'rollupProductAnalytics', check, date: yesterday?.date });
    }
  } catch (err) {
    log.error('analytics problem', { job: 'rollupProductAnalytics', check: 'rollup_failed', code: (err as { code?: string }).code ?? 'internal' });
    throw err;
  }
});

/**
 * Daily at 06:30 Toronto time (follows daylight saving): rebuilds the insights profile of each person who said yes,
 * ahead of the owner's 07:00 Toronto report. Also catches up any build queued at a yes that failed.
 * Does nothing while INSIGHTS_ENABLED is off.
 */
export const buildInsightsProfiles = scheduled({ schedule: 'every day 06:30', timeZone: 'America/Toronto', memory: '2GiB', cpu: 1, timeoutSeconds: 540 }, async () => {
  if (!INSIGHTS_ENABLED.value()) return;
  const d = deps();
  await buildProfiles({ db: d.db, meta: d.meta, data: d.data });
  // Rough workout areas of people who agreed to the notice that includes them (squares with 5+ people only).
  await buildWorkoutAreas({ db: d.db, meta: d.meta, data: d.data });
});

/** Daily: "KROK stopped syncing" to people whose phone has not synced for 3 days (at most weekly). Off while PUSH_ENABLED is off. */
export const syncStoppedAlerts = scheduled({ schedule: 'every day 17:13', timeZone: 'UTC', memory: '256MiB', timeoutSeconds: 300 }, async () => {
  if (!PUSH_ENABLED.value()) return;
  await sendSyncAlerts(deps().db, await fcmSender());
});

/**
 * Every 6 hours (after the analytics job): reads this project's rows from the Cloud Billing export (BigQuery) and the
 * AI test spend written by the evals, rewrites this and last month of costRollups, and emails (via the "KROK spending needs
 * attention" alert) budget thresholds, a month-end forecast over budget, spikes and a silent billing export, each once.
 */
export const rollupCosts = scheduled({ schedule: '37 */6 * * *', timeZone: 'UTC', memory: '512MiB', timeoutSeconds: 300 }, async () => {
  const project = process.env.GCLOUD_PROJECT ?? process.env.GCP_PROJECT ?? (JSON.parse(process.env.FIREBASE_CONFIG ?? '{}') as { projectId?: string }).projectId ?? '';
  const credential = applicationDefault();
  const bq = project ? new RestBigQuery(project, async () => (await credential.getAccessToken()).access_token) : null;
  try {
    const result = await rebuildCostRollups(deps().db, bq, project);
    log.info('cost rollup', { job: 'rollupCosts', count: result.days, records: result.billing.rows, status: result.billing.connected ? 'connected' : result.billing.reason ?? 'not_connected' });
    for (const p of result.newProblems) log.warn('cost problem', { job: 'rollupCosts', check: p.check, date: p.date ?? result.status.month });
  } catch (err) {
    log.error('cost problem', { job: 'rollupCosts', check: 'rollup_failed', code: (err as { code?: string }).code ?? 'internal' });
    throw err;
  }
});

/** Authenticated request-local upload/ingestion/readback. Never writes production user data. */
export const diagnosticProbe = onCall({ enforceAppCheck: ENFORCE_APP_CHECK, memory: '2GiB', cpu: 1, concurrency: 2, maxInstances: 3, timeoutSeconds: 300 }, wrap(async req => {
  const uid = uidOf(req);
  try { validateProbe(uid, req.data); } catch { throw new HttpsError('invalid-argument', 'Invalid diagnostic request or account mismatch.'); }
  if (!(await deps().tokens.hit(`diagnostic_${uid}`, 240, 3_600_000))) throw new HttpsError('resource-exhausted', 'Diagnostic request limit reached.');
  const user = await deps().meta.getUser(uid);
  if (!user || user.deleting) throw new HttpsError('failed-precondition', 'Account unavailable.');
  try { return await probeBatch(uid, req.data, user); }
  catch (error) { if (error instanceof DiagnosticProbeError) throw new HttpsError('failed-precondition', error.message); throw new HttpsError('internal', 'Diagnostic ingestion/readback failed.'); }
}));

// ---- Google Health exercise, sleep and daily values (docs/integrations/plans/google-health.md) --------------------

export const startGoogleHealthConnect = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return startGH({
    store: ghStore(),
    config: { clientId: GOOGLE_HEALTH_CLIENT_ID.value(), redirectUri: GOOGLE_HEALTH_REDIRECT_URI.value() },
    hit: (k, l, w) => deps().tokens.hit(k, l, w),
  }, uid, googleHealthOffered(uid));
}));

export const googleHealthConnectResult = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return ghConnectResult(ghStore(), uid, req.data, googleHealthOffered(uid));
}));

export const disconnectGoogleHealth = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  const d = deps();
  return disconnectGH({
    store: ghStore(),
    sources: { meta: d.meta, data: d.data },
    enqueueRevokeToken: (u, tokens) => enqueueGoogleHealth({ uid: u, revokeTokens: tokens }),
  }, uid);
}));

/** Google sends the browser here after the user approves or declines (hosting: /connect/googlehealth/callback). */
export const googleHealthCallback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.status(405).end(); return; }
  let target = 'krok-connect://googlehealth?status=error';
  try {
    const d = deps();
    target = await handleGoogleHealthCallback({
      store: ghStore(),
      crypter: ghCrypter(),
      client: new GoogleHealthClient(),
      enqueueSync: (u) => enqueueGoogleHealth({ uid: u }),
      purgeOld: (u, oldVersion) => purgeProvider({ meta: d.meta, data: d.data }, u, 'googlehealth', oldVersion),
      config: { clientId: GOOGLE_HEALTH_CLIENT_ID.value(), clientSecret: await ghClientSecret('googleHealthCallback'), redirectUri: GOOGLE_HEALTH_REDIRECT_URI.value() },
    }, req.query as Record<string, unknown>);
  } catch (err) {
    log.warn('googlehealth problem', { job: 'googleHealthCallback', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, target);
});

/** The only function that can decrypt Google Health tokens (runs as GOOGLE_HEALTH_SA): syncs or revokes one account. */
export const googleHealthSyncTask = onTaskDispatched(
  { serviceAccount: GOOGLE_HEALTH_SA, retryConfig: { maxAttempts: 5, minBackoffSeconds: 300 }, rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 1 }, memory: '512MiB', timeoutSeconds: 540 },
  async (req) => {
    const data = req.data as { uid?: unknown; revokeTokens?: unknown };
    const uid = typeof data.uid === 'string' ? data.uid : '';
    if (!uid) return;
    const d = deps();
    const crypter = new KmsCrypter(GOOGLE_HEALTH_KMS_KEY.value(), kmsToken, fetch, GH_PURPOSE);
    const client = new GoogleHealthClient();
    if (typeof data.revokeTokens === 'string') {
      const outcome = await revokeGoogleHealthToken({ crypter, client }, uid, data.revokeTokens, (req.retryCount ?? 0) >= 4);
      if (outcome === 'retry') throw new Error('googlehealth revoke retry');
      return;
    }
    const config = { clientId: GOOGLE_HEALTH_CLIENT_ID.value(), clientSecret: await ghClientSecret('googleHealthSyncTask'), redirectUri: GOOGLE_HEALTH_REDIRECT_URI.value() };
    await syncGoogleHealthUser({ store: ghStore(), sources: { meta: d.meta, data: d.data, now: Date.now }, crypter, client, config }, uid);
  },
);

/** Every 3 hours: queues a sync for each Google Health connection that is due. */
export const googleHealthSchedule = scheduled({ schedule: '47 */3 * * *', timeZone: 'UTC', memory: '256MiB', timeoutSeconds: 300 }, async () => {
  const now = Date.now();
  let uids: string[];
  try { uids = await ghStore().dueConnections(now, 2000); }
  catch (err) {
    if ((err as { code?: number }).code === 9) { log.info('googlehealth schedule waiting for index', { job: 'googleHealthSchedule' }); return; }
    throw err;
  }
  const slot = Math.floor(now / (3 * 3_600_000));
  let queued = 0;
  for (const uid of uids) {
    try { await enqueueGoogleHealth({ uid }, 0, `gh-${createHash('sha256').update(uid).digest('hex').slice(0, 24)}-${slot}`); queued++; }
    catch (err) { if ((err as { code?: string }).code !== 'functions/task-already-exists') log.warn('googlehealth problem', { job: 'googleHealthSchedule', check: 'enqueue_failed', code: (err as { code?: string }).code ?? 'internal' }); }
  }
  log.info('googlehealth schedule', { job: 'googleHealthSchedule', count: queued });
});

const xertConnectDeps = () => ({
  store: xertStore(),
  client: createXertClient(),
  crypter: xertCrypter(),
  clientId: XERT_CLIENT_ID.value(),
  clientSecret: () => xertClientSecret('xertConnect'),
  redirectUri: XERT_REDIRECT_URI.value(),
  enqueueRevoke: enqueueXertRevoke,
  now: Date.now,
});

export const xertConnectStart = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return startXertConnect(xertConnectDeps(), uid, xertOffered(uid));
}));

export const xertConnectResult = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return getXertConnectResult(xertStore(), uid, (req.data as { attempt?: unknown })?.attempt);
}));

export const setXertSettings = onCall(callableOpts, wrap((req) => setXertSendSettings(xertStore(), uidOf(req), req.data, Date.now())));

export const disconnectXert = onCall(callableOpts, wrap((req) => disconnectXT({ store: xertStore(), enqueueRevoke: enqueueXertRevoke, now: Date.now }, uidOf(req))));

/** Xert sends the browser here after the user approves or declines (hosting: /connect/xert/callback). */
export const xertCallback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.status(405).end(); return; }
  let outcome = 'error';
  try {
    const r = await handleXertCallback(xertConnectDeps(), req.query as { state?: string; code?: string; error?: string });
    outcome = r.outcome;
  } catch (err) {
    log.warn('xert problem', { job: 'xertCallback', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, `krok-connect://xert?status=${encodeURIComponent(outcome)}`);
});

/** Sends one workout (FIT file built on the phone) to Xert. Runs as XERT_SA, the only identity that can decrypt Xert tokens. */
export const xertUpload = onCall({ ...callableOpts, serviceAccount: XERT_SA, memory: '1GiB', timeoutSeconds: 60, maxInstances: 10 }, wrap(async (req) => {
  const d = deps();
  return relayXertUpload({
    store: xertStore(),
    crypter: xertCrypter(),
    client: createXertClient(),
    clientId: XERT_CLIENT_ID.value(),
    clientSecret: () => xertClientSecret('xertUpload'),
    lookup: new SyncedWorkoutLookup((u) => ({ uid: u, meta: d.meta, data: d.data, now: Date.now, tz: 'UTC' })),
    now: Date.now,
  }, uidOf(req), req.data);
}));

/** Revokes a disconnected user's Xert refresh token. Runs as XERT_SA. */
export const xertRevokeTask = onTaskDispatched(
  { serviceAccount: XERT_SA, retryConfig: { maxAttempts: 5, minBackoffSeconds: 60 }, rateLimits: { maxConcurrentDispatches: 4 }, memory: '256MiB', timeoutSeconds: 30 },
  async (req) => {
    const data = (req.data ?? {}) as { uid?: unknown; encryptedTokens?: unknown };
    if (typeof data.uid !== 'string' || !data.uid || typeof data.encryptedTokens !== 'string') return;
    await runXertRevoke({
      client: createXertClient(),
      crypter: xertCrypter(),
      clientId: XERT_CLIENT_ID.value(),
      clientSecret: () => xertClientSecret('xertRevokeTask'),
    }, data.uid, data.encryptedTokens);
  },
);

const rwgpsConnectDeps = () => ({
  store: rwgpsStore(),
  client: createRwgpsClient(),
  crypter: rwgpsCrypter(),
  clientId: RWGPS_CLIENT_ID.value(),
  clientSecret: () => rwgpsClientSecret('rwgpsConnect'),
  redirectUri: RWGPS_REDIRECT_URI.value(),
  enqueueRevoke: enqueueRwgpsRevoke,
  now: Date.now,
});

export const rwgpsConnectStart = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return startRwgpsConnect(rwgpsConnectDeps(), uid, rwgpsOffered(uid));
}));

export const rwgpsConnectResult = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return getRwgpsConnectResult(rwgpsStore(), uid, (req.data as { attempt?: unknown })?.attempt);
}));

export const setRwgpsSettings = onCall(callableOpts, wrap((req) => setRwgpsSendSettings(rwgpsStore(), uidOf(req), req.data, Date.now())));

export const disconnectRwgps = onCall(callableOpts, wrap((req) => disconnectRG({ store: rwgpsStore(), enqueueRevoke: enqueueRwgpsRevoke, now: Date.now }, uidOf(req))));

/** Ride with GPS sends the browser here after the user approves or declines (hosting: /connect/rwgps/callback). */
export const rwgpsCallback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.status(405).end(); return; }
  let outcome = 'error';
  try {
    const r = await handleRwgpsCallback(rwgpsConnectDeps(), req.query as { state?: string; code?: string; error?: string });
    outcome = r.outcome;
  } catch (err) {
    log.warn('rwgps problem', { job: 'rwgpsCallback', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, `krok-connect://rwgps?status=${encodeURIComponent(outcome)}`);
});

/** Sends one workout (FIT file built on the phone) to Ride with GPS. Runs as RWGPS_SA, the only identity that can decrypt Ride with GPS tokens. */
export const rwgpsUpload = onCall({ ...callableOpts, serviceAccount: RWGPS_SA, memory: '1GiB', timeoutSeconds: 60, maxInstances: 10 }, wrap(async (req) => {
  const d = deps();
  return relayRwgpsUpload({
    store: rwgpsStore(),
    crypter: rwgpsCrypter(),
    client: createRwgpsClient(),
    lookup: new SyncedWorkoutLookup((u) => ({ uid: u, meta: d.meta, data: d.data, now: Date.now, tz: 'UTC' })),
    now: Date.now,
  }, uidOf(req), req.data);
}));

/** Revokes a disconnected user's Ride with GPS access token. Runs as RWGPS_SA. */
export const rwgpsRevokeTask = onTaskDispatched(
  { serviceAccount: RWGPS_SA, retryConfig: { maxAttempts: 5, minBackoffSeconds: 60 }, rateLimits: { maxConcurrentDispatches: 4 }, memory: '256MiB', timeoutSeconds: 30 },
  async (req) => {
    const data = (req.data ?? {}) as { uid?: unknown; encryptedTokens?: unknown };
    if (typeof data.uid !== 'string' || !data.uid || typeof data.encryptedTokens !== 'string') return;
    await runRwgpsRevoke({
      client: createRwgpsClient(),
      crypter: rwgpsCrypter(),
      clientId: RWGPS_CLIENT_ID.value(),
      clientSecret: () => rwgpsClientSecret('rwgpsRevokeTask'),
    }, data.uid, data.encryptedTokens);
  },
);

// ---- Nolio push destination (docs/integrations/plans/nolio.md) ---------------------------------------------------

const nolioConnectDeps = (): NolioConnectDeps => ({
  store: nolioStore(),
  client: createNolioClient(),
  crypter: nolioCrypter(),
  clientId: NOLIO_CLIENT_ID.value(),
  clientSecret: () => nolioClientSecret('nolioConnect'),
  redirectUri: NOLIO_REDIRECT_URI.value(),
  enqueueRevoke: enqueueNolioRevoke,
  now: Date.now,
});

export const nolioConnectStart = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return startNolioConnect(nolioConnectDeps(), uid, nolioOffered(uid));
}));

export const nolioConnectResult = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return getNolioConnectResult(nolioStore(), uid, (req.data as { attempt?: unknown })?.attempt);
}));

export const setNolioSettings = onCall(callableOpts, wrap((req) => setNolioSendSettings(nolioStore(), uidOf(req), req.data, Date.now())));

export const disconnectNolio = onCall(callableOpts, wrap((req) => disconnectNL({ store: nolioStore(), enqueueRevoke: enqueueNolioRevoke, now: Date.now }, uidOf(req))));

/** Nolio sends the browser here after the user approves or declines (hosting: /connect/nolio/callback). */
export const nolioCallback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.status(405).end(); return; }
  let outcome = 'error';
  try {
    const r = await handleNolioCallback(nolioConnectDeps(), req.query as { state?: string; code?: string; error?: string });
    outcome = r.outcome;
  } catch (err) {
    log.warn('nolio problem', { job: 'nolioCallback', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, `krok-connect://nolio?status=${encodeURIComponent(outcome)}`);
});

/** Sends one workout (FIT file built on the phone) to Nolio. Runs as NOLIO_SA, the only identity that can decrypt Nolio tokens. */
export const nolioUpload = onCall({ ...callableOpts, serviceAccount: NOLIO_SA, memory: '1GiB', timeoutSeconds: 60, maxInstances: 10 }, wrap(async (req) => {
  const d = deps();
  return relayNolioUpload({
    store: nolioStore(),
    crypter: nolioCrypter(),
    client: createNolioClient(),
    clientId: NOLIO_CLIENT_ID.value(),
    clientSecret: () => nolioClientSecret('nolioUpload'),
    lookup: new SyncedWorkoutLookup((u) => ({ uid: u, meta: d.meta, data: d.data, now: Date.now, tz: 'UTC' })),
    now: Date.now,
  }, uidOf(req), req.data);
}));

/** Revokes a disconnected user's Nolio access token. Runs as NOLIO_SA. */
export const nolioRevokeTask = onTaskDispatched(
  { serviceAccount: NOLIO_SA, retryConfig: { maxAttempts: 5, minBackoffSeconds: 60 }, rateLimits: { maxConcurrentDispatches: 4 }, memory: '256MiB', timeoutSeconds: 30 },
  async (req) => {
    const data = (req.data ?? {}) as { uid?: unknown; encryptedTokens?: unknown };
    if (typeof data.uid !== 'string' || !data.uid || typeof data.encryptedTokens !== 'string') return;
    await runNolioRevoke({
      client: createNolioClient(),
      crypter: nolioCrypter(),
      clientId: NOLIO_CLIENT_ID.value(),
      clientSecret: () => nolioClientSecret('nolioRevokeTask'),
      now: Date.now,
    }, data.uid, data.encryptedTokens);
  },
);

// ---- Train xHale push destination (docs/integrations/plans/xhale.md) -------------------------------------------

const xhaleConnectDeps = (): XhaleConnectDeps => ({
  store: xhaleStore(),
  client: createXhaleClient(),
  crypter: xhaleCrypter(),
  clientId: XHALE_CLIENT_ID.value(),
  clientSecret: () => xhaleClientSecret('xhaleConnect'),
  redirectUri: XHALE_REDIRECT_URI.value(),
  enqueueRevoke: enqueueXhaleRevoke,
  now: Date.now,
});

export const xhaleConnectStart = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return startXhaleConnect(xhaleConnectDeps(), uid, xhaleOffered(uid));
}));

export const xhaleConnectResult = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return getXhaleConnectResult(xhaleStore(), uid, (req.data as { attempt?: unknown })?.attempt);
}));

export const setXhaleSettings = onCall(callableOpts, wrap((req) => setXhaleSendSettings(xhaleStore(), uidOf(req), req.data, Date.now())));

export const disconnectXhale = onCall(callableOpts, wrap((req) => disconnectXH({ store: xhaleStore(), enqueueRevoke: enqueueXhaleRevoke, now: Date.now }, uidOf(req))));

/** Train xHale sends the browser here after the user approves or declines (hosting: /connect/xhale/callback). */
export const xhaleCallback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.status(405).end(); return; }
  let outcome = 'error';
  try {
    const r = await handleXhaleCallback(xhaleConnectDeps(), req.query as { state?: string; code?: string; error?: string });
    outcome = r.outcome;
  } catch (err) {
    log.warn('xhale problem', { job: 'xhaleCallback', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, `krok-connect://train_xhale?status=${encodeURIComponent(outcome)}`);
});

/** Sends one workout (FIT file built on the phone) to Train xHale. Runs as XHALE_SA, the only identity that can decrypt Train xHale tokens. */
export const xhaleUpload = onCall({ ...callableOpts, serviceAccount: XHALE_SA, memory: '1GiB', timeoutSeconds: 60, maxInstances: 10 }, wrap(async (req) => {
  const d = deps();
  return relayXhaleUpload({
    store: xhaleStore(),
    crypter: xhaleCrypter(),
    client: createXhaleClient(),
    clientId: XHALE_CLIENT_ID.value(),
    clientSecret: () => xhaleClientSecret('xhaleUpload'),
    lookup: new SyncedWorkoutLookup((u) => ({ uid: u, meta: d.meta, data: d.data, now: Date.now, tz: 'UTC' })),
    now: Date.now,
  }, uidOf(req), req.data);
}));

/** Revokes a disconnected user's Train xHale access token. Runs as XHALE_SA. */
export const xhaleRevokeTask = onTaskDispatched(
  { serviceAccount: XHALE_SA, retryConfig: { maxAttempts: 5, minBackoffSeconds: 60 }, rateLimits: { maxConcurrentDispatches: 4 }, memory: '256MiB', timeoutSeconds: 30 },
  async (req) => {
    const data = (req.data ?? {}) as { uid?: unknown; encryptedTokens?: unknown };
    if (typeof data.uid !== 'string' || !data.uid || typeof data.encryptedTokens !== 'string') return;
    await runXhaleRevoke({
      client: createXhaleClient(),
      crypter: xhaleCrypter(),
      clientId: XHALE_CLIENT_ID.value(),
      clientSecret: () => xhaleClientSecret('xhaleRevokeTask'),
    }, data.uid, data.encryptedTokens);
  },
);

// ---- Map My Tracks push destination (docs/integrations/plans/map-my-tracks.md) ---------------------------------

const mmtConnectDeps = (): MmtConnectDeps => ({
  store: mmtStore(),
  client: createMmtClient(),
  crypter: mmtCrypter(),
  clientId: MMT_CLIENT_ID.value(),
  clientSecret: () => mmtClientSecret('mmtConnect'),
  redirectUri: MMT_REDIRECT_URI.value(),
  enqueueRevoke: enqueueMmtRevoke,
  now: Date.now,
});

export const mmtConnectStart = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return startMmtConnect(mmtConnectDeps(), uid, mmtOffered(uid));
}));

export const mmtConnectResult = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return getMmtConnectResult(mmtStore(), uid, (req.data as { attempt?: unknown })?.attempt);
}));

export const setMmtSettings = onCall(callableOpts, wrap((req) => setMmtSendSettings(mmtStore(), uidOf(req), req.data, Date.now())));

export const disconnectMmt = onCall(callableOpts, wrap((req) => disconnectMMT({ store: mmtStore(), enqueueRevoke: enqueueMmtRevoke, now: Date.now }, uidOf(req))));

/** Map My Tracks sends the browser here after the user approves or declines (hosting: /connect/mapmytracks/callback). */
export const mmtCallback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.status(405).end(); return; }
  let outcome = 'error';
  try {
    const r = await handleMmtCallback(mmtConnectDeps(), req.query as { state?: string; code?: string; error?: string });
    outcome = r.outcome;
  } catch (err) {
    log.warn('mmt problem', { job: 'mmtCallback', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, `krok-connect://map_my_tracks?status=${encodeURIComponent(outcome)}`);
});

/** Sends one workout (FIT file built on the phone) to Map My Tracks. Runs as MMT_SA, the only identity that can decrypt tokens. */
export const mmtUpload = onCall({ ...callableOpts, serviceAccount: MMT_SA, memory: '1GiB', timeoutSeconds: 60, maxInstances: 10 }, wrap(async (req) => {
  const d = deps();
  return relayMmtUpload({
    store: mmtStore(),
    crypter: mmtCrypter(),
    client: createMmtClient(),
    clientId: MMT_CLIENT_ID.value(),
    clientSecret: () => mmtClientSecret('mmtUpload'),
    lookup: new SyncedWorkoutLookup((u) => ({ uid: u, meta: d.meta, data: d.data, now: Date.now, tz: 'UTC' })),
    now: Date.now,
  }, uidOf(req), req.data);
}));

/** Revokes a disconnected user's Map My Tracks token. Runs as MMT_SA. */
export const mmtRevokeTask = onTaskDispatched(
  { serviceAccount: MMT_SA, retryConfig: { maxAttempts: 5, minBackoffSeconds: 60 }, rateLimits: { maxConcurrentDispatches: 4 }, memory: '256MiB', timeoutSeconds: 30 },
  async (req) => {
    const data = (req.data ?? {}) as { uid?: unknown; encryptedTokens?: unknown };
    if (typeof data.uid !== 'string' || !data.uid || typeof data.encryptedTokens !== 'string') return;
    await runMmtRevoke({
      client: createMmtClient(),
      crypter: mmtCrypter(),
      clientId: MMT_CLIENT_ID.value(),
      clientSecret: () => mmtClientSecret('mmtRevokeTask'),
    }, data.uid, data.encryptedTokens);
  },
);

// ---- MapMyFitness push destination (docs/integrations/plans/mapmyfitness.md) ---------------------------------

const mmfConnectDeps = (): MmfConnectDeps => ({
  store: mmfStore(),
  client: createMmfClient(),
  crypter: mmfCrypter(),
  clientId: MMF_CLIENT_ID.value(),
  clientSecret: () => mmfClientSecret('mmfConnect'),
  redirectUri: MMF_REDIRECT_URI.value(),
  enqueueRevoke: enqueueMmfRevoke,
  now: Date.now,
});

export const mmfConnectStart = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return startMmfConnect(mmfConnectDeps(), uid, mmfOffered(uid));
}));

export const mmfConnectResult = onCall(callableOpts, wrap((req) => {
  const uid = uidOf(req);
  return getMmfConnectResult(mmfStore(), uid, (req.data as { attempt?: unknown })?.attempt);
}));

export const setMmfSettings = onCall(callableOpts, wrap((req) => setMmfSendSettings(mmfStore(), uidOf(req), req.data, Date.now())));

export const disconnectMmf = onCall(callableOpts, wrap((req) => disconnectMMF({ store: mmfStore(), enqueueRevoke: enqueueMmfRevoke, now: Date.now }, uidOf(req))));

/** MapMyFitness sends the browser here after the user approves or declines (hosting: /connect/mapmyfitness/callback). */
export const mmfCallback = onRequest({ memory: '256MiB', invoker: 'public', timeoutSeconds: 30 }, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  if (req.method !== 'GET') { res.status(405).end(); return; }
  let outcome = 'error';
  try {
    const r = await handleMmfCallback(mmfConnectDeps(), req.query as { state?: string; code?: string; error?: string });
    outcome = r.outcome;
  } catch (err) {
    log.warn('mmf problem', { job: 'mmfCallback', check: 'internal', code: (err as { code?: string }).code ?? 'internal' });
  }
  res.redirect(302, `krok-connect://mapmyfitness?status=${encodeURIComponent(outcome)}`);
});

/** Sends one workout (FIT file converted to MapMyFitness v7.1 JSON on the server) to MapMyFitness. Runs as MMF_SA, the only identity that can decrypt tokens. */
export const mmfUpload = onCall({ ...callableOpts, serviceAccount: MMF_SA, memory: '1GiB', timeoutSeconds: 60, maxInstances: 10 }, wrap(async (req) => {
  const d = deps();
  return relayMmfUpload({
    store: mmfStore(),
    crypter: mmfCrypter(),
    client: createMmfClient(),
    clientId: MMF_CLIENT_ID.value(),
    clientSecret: () => mmfClientSecret('mmfUpload'),
    lookup: new SyncedWorkoutLookup((u) => ({ uid: u, meta: d.meta, data: d.data, now: Date.now, tz: 'UTC' })),
    now: Date.now,
  }, uidOf(req), req.data);
}));

/** Revokes a disconnected user's MapMyFitness connection. Runs as MMF_SA. */
export const mmfRevokeTask = onTaskDispatched(
  { serviceAccount: MMF_SA, retryConfig: { maxAttempts: 5, minBackoffSeconds: 60 }, rateLimits: { maxConcurrentDispatches: 4 }, memory: '256MiB', timeoutSeconds: 30 },
  async (req) => {
    const data = (req.data ?? {}) as { uid?: unknown; encryptedTokens?: unknown };
    if (typeof data.uid !== 'string' || !data.uid || typeof data.encryptedTokens !== 'string') return;
    await runMmfRevoke({
      client: createMmfClient(),
      crypter: mmfCrypter(),
      clientId: MMF_CLIENT_ID.value(),
      clientSecret: () => mmfClientSecret('mmfRevokeTask'),
      now: Date.now,
    }, data.uid, data.encryptedTokens);
  },
);

// ---- Airthings indoor-air readings (docs/integrations/plans/airthings.md) ----------------------------------------

/** The user pastes the Client ID and Secret of their own Airthings API client; checked, stored encrypted, first sync queued. */
export const connectAirthings = onCall({ ...callableOpts, timeoutSeconds: 60 }, wrap((req) => {
  const uid = uidOf(req);
  const d = deps();
  return connectAT({
    store: atStore(),
    crypter: atCrypter(),
    client: new AirthingsClient(),
    hit: (k, l, w) => d.tokens.hit(k, l, w),
    enqueueSync: (u) => enqueueAirthings({ uid: u }),
    purgeOld: (u, oldVersion) => purgeProvider({ meta: d.meta, data: d.data }, u, 'airthings', oldVersion),
  }, uid, req.data, airthingsOffered(uid));
}));

export const disconnectAirthings = onCall(callableOpts, wrap((req) => {
  const d = deps();
  return disconnectAT({ store: atStore(), sources: { meta: d.meta, data: d.data } }, uidOf(req));
}));

/** The only function that can decrypt the Airthings credentials (runs as AIRTHINGS_SA): syncs one account. */
export const airthingsSyncTask = onTaskDispatched(
  { serviceAccount: AIRTHINGS_SA, retryConfig: { maxAttempts: 3, minBackoffSeconds: 300 }, rateLimits: { maxConcurrentDispatches: 4, maxDispatchesPerSecond: 1 }, memory: '512MiB', timeoutSeconds: 540 },
  async (req) => {
    const uid = typeof (req.data as { uid?: unknown })?.uid === 'string' ? (req.data as { uid: string }).uid : '';
    if (!uid) return;
    const d = deps();
    await syncAirthingsUser({
      store: atStore(),
      sources: { meta: d.meta, data: d.data, now: Date.now },
      crypter: new KmsCrypter(AIRTHINGS_KMS_KEY.value(), kmsToken, fetch, AT_PURPOSE),
      client: new AirthingsClient(),
    }, uid);
  },
);

/** Every 3 hours: queues a sync for each Airthings connection that is due. */
export const airthingsSchedule = scheduled({ schedule: '53 */3 * * *', timeZone: 'UTC', memory: '256MiB', timeoutSeconds: 300 }, async () => {
  const now = Date.now();
  let uids: string[];
  try { uids = await atStore().dueConnections(now, 2000); }
  catch (err) {
    if ((err as { code?: number }).code === 9) { log.info('airthings schedule waiting for index', { job: 'airthingsSchedule' }); return; }
    throw err;
  }
  const slot = Math.floor(now / (3 * 3_600_000));
  let queued = 0;
  for (const uid of uids) {
    try { await enqueueAirthings({ uid }, 0, `at-${createHash('sha256').update(uid).digest('hex').slice(0, 24)}-${slot}`); queued++; }
    catch (err) { if ((err as { code?: string }).code !== 'functions/task-already-exists') log.warn('airthings problem', { job: 'airthingsSchedule', check: 'enqueue_failed', code: (err as { code?: string }).code ?? 'internal' }); }
  }
  log.info('airthings schedule', { job: 'airthingsSchedule', count: queued });
});
