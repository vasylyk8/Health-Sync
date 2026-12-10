/**
 * Shared by the connect page and the Android page: device class, best-effort demand events and the
 * "email me if Android launches" form. No cookies or browser storage: events carry only the connection
 * attempt the assistant started, when there is one.
 */

export type Device = 'iphone' | 'android' | 'computer';

export function device(): Device {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return 'android';
  // iPadOS reports a Mac; treat it as a computer, like the server does.
  if (/iPhone|iPod|iPad/i.test(ua)) return 'iphone';
  return 'computer';
}

/** Fire-and-forget; counting must never get in the way of connecting. */
export function track(request: string | null, kind: 'view' | 'choice' | 'source', value?: string) {
  if (!request) return;
  void fetch('/oauth/demand/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
    body: JSON.stringify({ request, kind, value }) }).catch(() => undefined);
}

/** Wires the Android sign-up form inside `root` (markup in android.html / connect.html). */
export function setUpWaitlist(root: HTMLElement, surface: 'connect' | 'android_page', request: string | null) {
  const shownAt = Date.now();
  const form = root.querySelector<HTMLFormElement>('.waitlist-form')!;
  const email = form.querySelector<HTMLInputElement>('input[type=email]')!;
  const trap = form.querySelector<HTMLInputElement>('input[name=website]')!;
  const submit = form.querySelector<HTMLButtonElement>('button[type=submit]')!;
  const message = root.querySelector<HTMLElement>('.waitlist-message')!;
  const done = root.querySelector<HTMLElement>('.waitlist-done')!;
  let source: string | undefined;
  for (const input of form.querySelectorAll<HTMLInputElement>('input[name=source]')) {
    input.onchange = () => { source = input.value; track(request, 'source', source); };
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    message.textContent = '';
    if (!email.checkValidity()) { message.textContent = 'Enter a valid email address.'; email.focus(); return; }
    submit.disabled = true;
    try {
      const response = await fetch('/oauth/demand/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.value, surface, request, source, website: trap.value, elapsedMs: Date.now() - shownAt }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.message ?? 'Could not save your email. Try again.');
      form.hidden = true;
      done.hidden = false;
      done.focus();
    } catch (error) {
      message.textContent = error instanceof Error ? error.message : 'Could not save your email. Try again.';
      submit.disabled = false;
    }
  };
}
