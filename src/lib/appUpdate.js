// Keeps the installed app up to date. A phone often keeps the app open for days
// in the background, so new versions are looked for every time it comes back to
// the front, and the page reloads itself into the new version. It never reloads
// while something could be lost: a scan, a photo being taken, a form.

/* global __APP_VERSION__ */
export const APP_VERSION = typeof __APP_VERSION__ === 'undefined' ? 'dev' : __APP_VERSION__;

const SAFE_PATHS = ['/', '/history', '/analytics', '/settings'];
const busy = new Set();
let pickerOpen = false;   // camera or gallery open: the photo comes back to this page
let updateReady = false;

const canReload = () => busy.size === 0 && !pickerOpen;

export function reloadIfUpdated() {
  if (!updateReady || !canReload() || !SAFE_PATHS.includes(window.location.pathname)) return;
  updateReady = false;
  window.location.reload();
}

// Pages mark work that a reload would interrupt.
export function setBusy(name, on) {
  if (on) busy.add(name);
  else busy.delete(name);
}

export function startAppUpdates() {
  // An update removes the old version's files. If this page still wants one of
  // them, reload to get the new version (at most once per 10 s).
  window.addEventListener('vite:preloadError', () => {
    if (window.location.pathname === '/' && !canReload()) return;
    const last = Number(sessionStorage.getItem('reloaded_at')) || 0;
    if (Date.now() - last < 10000) return;
    sessionStorage.setItem('reloaded_at', String(Date.now()));
    window.location.reload();
  });

  if (!('serviceWorker' in navigator)) return;

  const isPicker = e => e.target instanceof HTMLInputElement && e.target.type === 'file';
  document.addEventListener('click', e => { if (isPicker(e)) pickerOpen = true; }, true);
  for (const type of ['change', 'cancel']) {
    document.addEventListener(type, e => { if (isPicker(e)) pickerOpen = false; }, true);
  }

  // The very first install also takes control of the page; that is no update.
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) { updateReady = true; reloadIfUpdated(); }
    hadController = true;
  });

  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) return;
        reloadIfUpdated();
        reg.update().catch(() => {}); // offline: try again next time
      });
    } catch (e) {
      console.warn('service worker:', e);
    }
  });
}
