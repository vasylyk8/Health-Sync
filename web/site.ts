/**
 * Homepage, setup page and Android page: one anonymous visit count per page load, and the setup page's copy button.
 * No cookies, no browser storage, nothing identifying is sent: the server keeps only a daily total per page and
 * device class (iPhone, Android phone or computer).
 */

const post = (body: Record<string, string>) => {
  void fetch('/oauth/demand/page', { method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
    body: JSON.stringify(body) }).catch(() => undefined);
};

export function countVisit(page: 'home' | 'setup' | 'android') { post({ page }); }

/** Copy buttons stay hidden without JavaScript or the clipboard API; the text is selectable either way. */
function setUpCopyButtons() {
  if (!navigator.clipboard) return;
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-copy]')) {
    const source = document.getElementById(button.dataset.copy!);
    if (!source) continue;
    button.hidden = false;
    button.onclick = async () => {
      try {
        await navigator.clipboard.writeText(source.textContent!.trim());
        button.textContent = 'Copied';
        setTimeout(() => { button.textContent = 'Copy'; }, 2000);
        post({ action: 'copy', what: 'claude_url' });
      } catch { button.textContent = 'Select and copy the link'; }
    };
  }
}

const page = document.body.dataset.page;
if (page === 'home' || page === 'setup') {
  countVisit(page);
  setUpCopyButtons();
}
