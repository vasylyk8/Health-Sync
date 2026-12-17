import { initializeApp } from '../firebase/functions/node_modules/firebase/app';
import { getAuth, OAuthProvider, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut, signInWithEmailAndPassword } from '../firebase/functions/node_modules/firebase/auth';
import { device, setUpWaitlist, track } from './waitlist';

const status = document.querySelector<HTMLElement>('#status')!;
const signIn = document.querySelector<HTMLButtonElement>('#sign-in')!;
const approve = document.querySelector<HTMLButtonElement>('#approve')!;
const deny = document.querySelector<HTMLButtonElement>('#deny')!;
const queryParams = new URL(location.href).searchParams;
const request = queryParams.get('request');
const deviceMode = queryParams.get('device') === '1';
let activeUserCode = queryParams.get('user_code')?.trim() ?? '';
const newUser = document.querySelector<HTMLElement>('#new-user')!;
const deviceEntry = document.querySelector<HTMLElement>('#device-entry')!;
const deviceForm = document.querySelector<HTMLFormElement>('#device-form')!;
const deviceInput = document.querySelector<HTMLInputElement>('#device-code')!;
const localWarning = document.querySelector<HTMLElement>('#local-warning')!;

const ASSISTANT_NAMES: Record<string, string> = {
  claude: 'Claude', chatgpt: 'ChatGPT', gemini: 'Gemini', antigravity: 'Antigravity',
  muse: 'Muse', perplexity: 'Perplexity', grok: 'Grok', manus: 'Manus', notion: 'Notion',
  codex: 'Codex', claudecode: 'Claude Code', cursor: 'Cursor', geminicli: 'Gemini CLI',
  openclaw: 'OpenClaw', hermes: 'Hermes Agent', devagent: 'Developer Agent',
};

interface ConsentRequestInfo {
  clientName: string;
  provider: string;
  callbackHost?: string;
  userCode?: string;
  scopes: string[];
  isLocalClient?: boolean;
  isDeviceFlow?: boolean;
}

/**
 * New visitors: on a computer, ask which phone they will use; on a phone, go straight to the matching path.
 * Existing users never need this: Sign in with Apple stays the main button above it.
 */
function setUpNewUser() {
  const kind = device();
  const iphone = document.querySelector<HTMLElement>('#iphone-path')!, android = document.querySelector<HTMLElement>('#android-path')!;
  const question = document.querySelector<HTMLElement>('#phone-question')!;
  const store = document.querySelector<HTMLAnchorElement>('#store-link')!;
  const show = (path: 'iphone' | 'android', chosen: boolean) => {
    question.hidden = kind !== 'computer';
    iphone.hidden = path !== 'iphone';
    android.hidden = path !== 'android';
    if (chosen) track(request, 'choice', path);
    for (const b of question.querySelectorAll<HTMLButtonElement>('[data-choice]')) b.setAttribute('aria-pressed', String(b.dataset.choice === path));
  };
  // The QR code is for people on a computer; on a phone the App Store button is enough.
  document.querySelector<HTMLElement>('#qr')!.hidden = kind !== 'computer';
  store.href = `/go/ios?src=${kind === 'computer' ? 'connect_link' : 'connect_mobile'}`;
  store.onclick = () => { if (kind !== 'computer') track(request, 'choice', 'iphone'); };
  for (const b of question.querySelectorAll<HTMLButtonElement>('[data-choice]')) b.onclick = () => show(b.dataset.choice as 'iphone' | 'android', true);
  for (const b of newUser.querySelectorAll<HTMLButtonElement>('[data-show]')) b.onclick = () => show(b.dataset.show as 'iphone' | 'android', true);
  if (kind === 'iphone') show('iphone', false);
  if (kind === 'android') show('android', false);
  setUpWaitlist(android, 'connect', request);
}
setUpNewUser();

/** Opened directly, not from an assistant: show the setup help at once, without waiting for sign-in to load. */
function showDirectVisit() {
  status.textContent = 'To connect, start in ChatGPT or Claude and select Connect. New to KROK? Set it up first.';
  document.querySelector<HTMLElement>('#set-up-done')!.hidden = true;
  document.querySelector<HTMLElement>('#expiry-note')!.hidden = true;
  document.querySelector<HTMLElement>('#come-back')!.textContent = 'When your workouts have synced, start the connection in ChatGPT or Claude.';
  newUser.hidden = false;
}
if (!request && !deviceMode) showDirectVisit();

async function start() {
  if (!request && !deviceMode) return;
  const configResponse = await fetch('/__/firebase/init.json');
  if (!configResponse.ok) throw new Error('KROK sign-in is not configured. Please try again later.');
  const config = await configResponse.json();
  // Serve login and Firebase auth helpers from the same Hosting origin. This avoids
  // third-party storage restrictions during redirect sign-in on Safari.
  const auth = getAuth(initializeApp({ ...config, authDomain: location.hostname }));
  // A failed Apple callback must not leave the user stranded without retry/cancel.
  let appleRedirectFailed = false;
  try { await getRedirectResult(auth); }
  catch { appleRedirectFailed = true; }

  const consent = document.querySelector<HTMLElement>('#consent')!;
  let activeAssistantName = 'your assistant';
  let loadedConsent = false;
  let wasSignedIn = false;

  const updateUser = () => {
    if (!loadedConsent) return;
    const user = auth.currentUser;
    signIn.hidden = !!user;
    // Signed in means an existing KROK account: the new-visitor setup is no longer needed.
    newUser.hidden = !!user;
    approve.disabled = !user;
    document.querySelector<HTMLElement>('#switch-account')!.hidden = !user;
    // Make the two-step flow explicit: after Apple sign-in, the only thing left is "Allow access".
    consent.classList.toggle('locked', !user);
    document.querySelector<HTMLElement>('#step-signin')!.className = user ? 'done' : 'current';
    document.querySelector<HTMLElement>('#step-allow')!.className = user ? 'current' : '';
    status.className = user ? 'ok' : '';
    if (user && !wasSignedIn) approve.focus();
    wasSignedIn = !!user;
    status.textContent = user ? 'Signed in. Tap Allow access to finish connecting.'
      : appleRedirectFailed ? 'Apple sign-in did not complete. Try signing in again, or cancel and restart the connection in your assistant. If Apple shows a different app, cancel and contact KROK support.'
      : 'Already use KROK? Sign in with Apple, using the Apple Account from the KROK app. Reviewers: open the test account section below.';
  };

  const renderConsent = (info: ConsentRequestInfo) => {
    activeAssistantName = ASSISTANT_NAMES[info.provider] ?? 'your assistant';
    document.querySelector<HTMLElement>('#assistant')!.textContent = activeAssistantName;
    document.querySelector<HTMLElement>('#title')!.textContent = `Connect KROK to ${activeAssistantName}`;
    for (const el of document.querySelectorAll<HTMLElement>('.assistant-name')) el.textContent = activeAssistantName;
    if (info.isDeviceFlow) {
      document.querySelector<HTMLElement>('#client')!.textContent = `Connecting ${info.clientName} (code ${info.userCode ?? activeUserCode}).`;
      localWarning.textContent = `Confirm that code ${info.userCode ?? activeUserCode} matches the one shown in your terminal or agent. Any app can send this link — never approve a code you received from someone else.`;
      localWarning.hidden = false;
    } else if (info.isLocalClient) {
      document.querySelector<HTMLElement>('#client')!.textContent = `Connecting ${info.clientName} (${info.callbackHost ?? 'localhost'}).`;
      localWarning.textContent = `Any program on your computer can call itself "${info.clientName}" and request local access. Only tap Allow access if you just started connecting ${activeAssistantName} yourself.`;
      localWarning.hidden = false;
    } else {
      document.querySelector<HTMLElement>('#client')!.textContent = `Connecting ${info.clientName} (${info.callbackHost ?? ''}).`;
      localWarning.hidden = true;
    }
    const scopes = info.scopes;
    const extras = [scopes.includes('health:events:read') && 'nutrition entries', scopes.includes('health:profile:read') && 'health profile (age, sex)']
      .filter(Boolean).join(' and ');
    document.querySelector<HTMLElement>('#permissions')!.textContent =
      `Reads the Apple Health data you chose to sync in KROK: workouts, daily summaries and GPS routes (first and last 300 m hidden unless you ask for them)${extras ? `, plus ${extras} if you turned them on` : ''}.`;
    deviceEntry.hidden = true;
    consent.hidden = false;
    document.querySelector<HTMLElement>('#progress')!.hidden = false;
    loadedConsent = true;
    updateUser();
  };

  onAuthStateChanged(auth, updateUser);
  signIn.onclick = async () => {
    appleRedirectFailed = false;
    if (deviceMode && activeUserCode) {
      const next = new URL(location.href);
      next.searchParams.set('device', '1');
      next.searchParams.set('user_code', activeUserCode);
      history.replaceState(null, '', next.toString());
    }
    try { await signInWithRedirect(auth, new OAuthProvider('apple.com')); }
    catch { status.textContent = 'Apple sign-in could not start. Try again.'; }
  };
  // New iPhone users who set up the app while this page stayed open can finish here, without going back.
  document.querySelector<HTMLButtonElement>('#set-up-sign-in')!.onclick = () => signIn.click();
  document.querySelector<HTMLButtonElement>('#switch-account')!.onclick = async () => { await signOut(auth); updateUser(); };

  const loadDeviceCode = async (raw: string) => {
    const cleaned = raw.trim();
    if (!cleaned) { status.textContent = 'Enter the code shown by your developer agent.'; return; }
    status.className = '';
    status.textContent = 'Checking code…';
    const infoResponse = await fetch(`/oauth/device/request?code=${encodeURIComponent(cleaned)}`);
    const info = await infoResponse.json();
    if (!infoResponse.ok) throw new Error(info.message ?? 'This device code is invalid or expired. Start again in your assistant.');
    activeUserCode = info.userCode ?? cleaned;
    const next = new URL(location.href);
    next.searchParams.set('device', '1');
    next.searchParams.set('user_code', activeUserCode);
    history.replaceState(null, '', next.toString());
    renderConsent(info as ConsentRequestInfo);
  };

  if (request) {
    const infoResponse = await fetch(`/oauth/request/${encodeURIComponent(request)}`);
    const info = await infoResponse.json();
    if (!infoResponse.ok) throw new Error(info.message ?? 'This request expired. Start again in your assistant.');
    track(request, 'view');
    renderConsent(info as ConsentRequestInfo);
  } else if (deviceMode) {
    deviceForm.onsubmit = async (event) => {
      event.preventDefault();
      try { await loadDeviceCode(deviceInput.value); }
      catch (error) {
        status.className = '';
        status.textContent = error instanceof Error ? error.message : 'This device code is invalid or expired. Start again in your assistant.';
        deviceEntry.hidden = false;
      }
    };
    if (activeUserCode) {
      deviceInput.value = activeUserCode;
      try { await loadDeviceCode(activeUserCode); }
      catch (error) {
        status.className = '';
        status.textContent = error instanceof Error ? error.message : 'This device code is invalid or expired. Start again in your assistant.';
        deviceEntry.hidden = false;
        deviceInput.focus();
      }
    } else {
      status.className = '';
      status.textContent = 'Enter the code from your terminal or developer agent to continue.';
      deviceEntry.hidden = false;
      deviceInput.focus();
    }
  }

  const finish = async (accepted: boolean) => {
    approve.disabled = deny.disabled = true;
    try {
      const token = accepted ? await auth.currentUser?.getIdToken(true) : undefined;
      if (request) {
        const response = await fetch('/oauth/consent', { method: 'POST', headers: {
          'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}),
        }, body: JSON.stringify({ request, approve: accepted }) });
        const body = await response.json();
        if (!response.ok) throw new Error(body.message ?? 'Could not authorize access. Try again.');
        location.assign(body.redirect);
        return;
      }
      const response = await fetch('/oauth/device/consent', { method: 'POST', headers: {
        'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}),
      }, body: JSON.stringify({ userCode: activeUserCode, approve: accepted }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message ?? 'Could not authorize access. Try again.');
      consent.hidden = true;
      signIn.hidden = true;
      newUser.hidden = true;
      document.querySelector<HTMLElement>('#progress')!.hidden = true;
      status.className = body.approved ? 'ok' : '';
      status.textContent = body.approved
        ? `Authorized. Return to ${activeAssistantName} in your terminal or editor to continue.`
        : 'Cancelled. Access was not granted; you can close this page.';
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Could not connect. Please retry.';
      deny.disabled = false;
      approve.disabled = !auth.currentUser;
    }
  };
  approve.onclick = () => void finish(true);
  deny.onclick = () => void finish(false);
  // Reviewer accounts must be explicitly marked by an administrator; ordinary
  // password accounts cannot authorize health access. Never ship a bypass credential.
  document.querySelector<HTMLFormElement>('#reviewer-form')!.onsubmit = async (event) => {
    event.preventDefault();
    try {
      await signInWithEmailAndPassword(auth, document.querySelector<HTMLInputElement>('#reviewer-email')!.value,
        document.querySelector<HTMLInputElement>('#reviewer-password')!.value);
      document.querySelector<HTMLInputElement>('#reviewer-password')!.value = '';
      updateUser();
    } catch { status.textContent = 'Test account sign-in failed. Check the email and password from the review notes, with no extra spaces.'; }
  };
}
void start().catch((error) => { status.textContent = error instanceof Error ? error.message : 'Could not load KROK sign-in. Please retry.'; });
