// Xcode Cloud workflow setup through the App Store Connect API (ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_P8, ASC_APP_ID).
//   node scripts/xcode-cloud.mjs show            prints the product and workflows (no secrets)
//   node scripts/xcode-cloud.mjs apply           adds a test action and a pull-request start condition to "Default"
import { createSign } from 'node:crypto';

const { ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_P8, ASC_APP_ID } = process.env;
for (const [k, v] of Object.entries({ ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_P8, ASC_APP_ID })) if (!v) throw new Error(`${k} is required`);
const b64 = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
function token() {
  const now = Math.floor(Date.now() / 1000);
  const data = `${b64({ alg: 'ES256', kid: ASC_KEY_ID, typ: 'JWT' })}.${b64({ iss: ASC_ISSUER_ID, iat: now, exp: now + 1200, aud: 'appstoreconnect-v1' })}`;
  const sig = createSign('SHA256').update(data).sign({ key: ASC_KEY_P8.replace(/\\n/g, '\n'), dsaEncoding: 'ieee-p1363' });
  return `${data}.${sig.toString('base64url')}`;
}
async function api(method, path, body) {
  const res = await fetch(`https://api.appstoreconnect.apple.com${path}`, {
    method, headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${text.slice(0, 1500)}`);
  return text ? JSON.parse(text) : {};
}

const mode = process.argv[2] ?? 'show';
const product = (await api('GET', `/v1/apps/${ASC_APP_ID}/ciProduct`)).data;
console.log('product', product.id, product.attributes?.name);
const workflows = (await api('GET', `/v1/ciProducts/${product.id}/workflows`)).data;
for (const w of workflows) console.log(JSON.stringify({ id: w.id, ...w.attributes }, null, 2));
const def = workflows.find((w) => w.attributes.name === 'Default');
if (mode === 'apply') {
  if (!def) throw new Error('No "Default" workflow');
  const a = def.attributes;
  const build = a.actions.find((x) => x.actionType !== 'TEST') ?? a.actions[0];
  const test = {
    name: 'Test - iOS', actionType: 'TEST', scheme: 'HealthSyncCloudTests', platform: build.platform ?? 'IOS', isRequiredToPass: true,
    testConfiguration: { kind: 'USE_SCHEME_SETTINGS', testDestinations: [{ kind: 'SIMULATOR', deviceTypeName: 'iPhone 17 Pro', deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro', runtimeName: 'Latest from Selected Xcode (iOS)', runtimeIdentifier: 'default' }] },
  };
  const actions = [...a.actions.filter((x) => x.actionType !== 'TEST'), test];
  const attributes = { actions };
  if (!a.pullRequestStartCondition) attributes.pullRequestStartCondition = { source: { isAllMatch: true, patterns: [] }, destination: { isAllMatch: false, patterns: [{ pattern: 'main', isPrefix: false }] }, filesAndFoldersRule: { mode: 'START_IF_ANY_FILE_MATCHES', matchers: [{ directory: 'ios', fileExtension: '', fileName: '' }, { directory: 'shared', fileExtension: '', fileName: '' }] }, autoCancel: true };
  const updated = await api('PATCH', `/v1/ciWorkflows/${def.id}`, { data: { type: 'ciWorkflows', id: def.id, attributes } });
  console.log('updated', JSON.stringify(updated.data.attributes, null, 2));
}
