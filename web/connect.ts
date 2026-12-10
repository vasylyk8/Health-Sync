import { initializeApp } from '../firebase/functions/node_modules/firebase/app';
import { getAuth, OAuthProvider, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut, signInWithEmailAndPassword } from '../firebase/functions/node_modules/firebase/auth';
import { device, setUpWaitlist, track } from './waitlist';

const status = document.querySelector<HTMLElement>('#status')!;
const signIn = document.querySelector<HTMLButtonElement>('#sign-in')!;
const approve = document.querySelector<HTMLButtonElement>('#approve')!;
const deny = document.querySelector<HTMLButtonElement>('#deny')!;
const request = new URL(location.href).searchParams.get('request');
const fullRoutes = document.querySelector<HTMLInputElement>('#full-routes')!;
const newUser = document.querySelector<HTMLElement>('#new-user')!;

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
if (!request) showDirectVisit();

async function start() {
  if (!request) return;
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
  const infoResponse = await fetch(`/oauth/request/${encodeURIComponent(request)}`);
  const info = await infoResponse.json();
  if (!infoResponse.ok) throw new Error(info.message ?? 'This request expired. Start again in your assistant.');
  const assistantName = info.provider === 'claude' ? 'Claude' : 'ChatGPT';
  document.querySelector<HTMLElement>('#assistant')!.textContent = assistantName;
  document.querySelector<HTMLElement>('#title')!.textContent = `Connect KROK to ${assistantName}`;
  for (const el of document.querySelectorAll<HTMLElement>('.assistant-name')) el.textContent = assistantName;
  track(request, 'view');
  document.querySelector<HTMLElement>('#client')!.textContent = `Connecting ${info.clientName} (${info.callbackHost}).`;
  // One plain-language sentence; optional sensitive groups are named only when this connection requests them.
  const scopes = info.scopes as string[];
  const extras = [scopes.includes('health:events:read') && 'nutrition entries', scopes.includes('health:profile:read') && 'health profile (age, sex)']
    .filter(Boolean).join(' and ');
  document.querySelector<HTMLElement>('#permissions')!.textContent =
    `Reads the Apple Health data you chose to sync in KROK: workouts, daily summaries and GPS routes (first and last 300 m hidden)${extras ? `, plus ${extras} if you turned them on` : ''}.`;
  document.querySelector<HTMLElement>('#full-route-option')!.hidden = !info.scopes.includes('health:routes:full');
  const consent = document.querySelector<HTMLElement>('#consent')!;
  consent.hidden = false;
  signIn.hidden = false;
  document.querySelector<HTMLElement>('#progress')!.hidden = false;
  let wasSignedIn = false;
  const updateUser = () => {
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
  onAuthStateChanged(auth, updateUser);
  signIn.onclick = async () => {
    appleRedirectFailed = false;
    try { await signInWithRedirect(auth, new OAuthProvider('apple.com')); }
    catch { status.textContent = 'Apple sign-in could not start. Try again.'; }
  };
  // New iPhone users who set up the app while this page stayed open can finish here, without going back.
  document.querySelector<HTMLButtonElement>('#set-up-sign-in')!.onclick = () => signIn.click();
  document.querySelector<HTMLButtonElement>('#switch-account')!.onclick = async () => { await signOut(auth); updateUser(); };
  const finish = async (accepted: boolean) => {
    approve.disabled = deny.disabled = true;
    try {
      const token = accepted ? await auth.currentUser?.getIdToken(true) : undefined;
      const response = await fetch('/oauth/consent', { method: 'POST', headers: {
        'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}),
      }, body: JSON.stringify({ request, approve: accepted, fullRoutes: fullRoutes.checked }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message ?? 'Could not authorize access. Try again.');
      location.assign(body.redirect);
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
