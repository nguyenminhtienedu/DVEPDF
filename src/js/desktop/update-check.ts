/**
 * Automatic update check (desktop): checks GitHub Releases periodically.
 * When a newer version is available, a status bar badge and a compact corner
 * popup appear with release notes and a one-click in-place "Update now"
 * button. For Windows Setup installations, it downloads, verifies SHA-256,
 * installs silently over the existing app, and restarts without uninstalling.
 */
import { getStoredItem, setStoredItem } from '../utils/safe-storage.js';
import { getBridge, type UpdateCheckResult } from './bridge.js';
import { ds } from './strings.js';

const AUTO_KEY = 'cit:auto-update-check';
const RESULT_KEY = 'cit:update-check';
/** When the popup may show again after "Later" or closing it. */
const SNOOZE_KEY = 'cit:update-snoozed-until';
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const SNOOZE_MS = 24 * 60 * 60 * 1000;
const DIALOG_ID = 'desktop-update-dialog';
const TOAST_ID = 'desktop-update-toast';

type ShownResult = Omit<StoredResult, 'time'>;

interface StoredResult {
  time: number;
  /** Version that was running when the check was made. */
  current: string;
  latest: string;
  newer: boolean;
  url: string;
  canInstall?: boolean;
  notes?: string;
}

export function autoUpdateEnabled(): boolean {
  return getStoredItem(AUTO_KEY) !== 'false';
}

export function setAutoUpdate(enabled: boolean): void {
  setStoredItem(AUTO_KEY, String(enabled));
}

/** Keeps a successful check, so pages do not re-fetch within the interval. */
export function rememberUpdateResult(result: UpdateCheckResult): void {
  if (result.ok === false) return;
  const stored: StoredResult = {
    time: Date.now(),
    current: result.current,
    latest: result.latest,
    newer: result.newer,
    url: result.url,
    canInstall: result.canInstall,
    notes: result.notes,
  };
  setStoredItem(RESULT_KEY, JSON.stringify(stored));
}

function readStoredResult(): StoredResult | null {
  try {
    const stored = JSON.parse(getStoredItem(RESULT_KEY) || 'null');
    return stored && typeof stored.latest === 'string' ? stored : null;
  } catch {
    return null;
  }
}

function runningVersion(): string {
  return document.getElementById('app-version')?.textContent?.trim() ?? '';
}

/** The last result if it is still good, else a fresh one from GitHub. */
async function latestResult(): Promise<StoredResult | null> {
  const stored = readStoredResult();
  const fresh =
    stored &&
    stored.current === runningVersion() &&
    Date.now() - stored.time < CHECK_INTERVAL_MS;
  if (fresh) return stored;

  const bridge = getBridge();
  if (!bridge) return null;
  try {
    rememberUpdateResult(await bridge.checkForUpdate());
  } catch (e) {
    console.warn('[Desktop] Update check failed:', e);
    return null;
  }
  const updated = readStoredResult();
  return updated && updated.current === runningVersion() ? updated : null;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function snoozePopup(): void {
  setStoredItem(SNOOZE_KEY, String(Date.now() + SNOOZE_MS));
}

function closeDialog(): void {
  snoozePopup();
  document.getElementById(DIALOG_ID)?.remove();
}

function closeToast(snooze = false): void {
  if (snooze) snoozePopup();
  document.getElementById(TOAST_ID)?.remove();
}

/** Builds a safe changelog box from plain/markdown release lines using textContent only. */
function renderNotesBox(notes?: string): HTMLElement | null {
  const raw = notes?.trim();
  if (!raw) return null;

  const box = el('div', 'desktop-update-notes');
  box.append(el('div', 'desktop-update-notes-title', ds('updateNotesTitle')));

  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  let list: HTMLUListElement | null = null;

  for (const line of lines) {
    const bulletMatch = /^[-*•]\s+(.+)$/.exec(line);
    if (bulletMatch) {
      if (!list) {
        list = el('ul', 'desktop-update-notes-list');
        box.append(list);
      }
      list.append(el('li', '', bulletMatch[1].replace(/[`*]/g, '').trim()));
    } else {
      list = null;
      const clean = line
        .replace(/^#{1,4}\s+/, '')
        .replace(/[`*]/g, '')
        .trim();
      if (clean) box.append(el('p', 'mb-1 last:mb-0', clean));
    }
  }
  return box;
}

/** Download, check and run the installer; the app quits when it starts. */
async function install(
  result: ShownResult,
  actions: HTMLElement,
  status: HTMLElement,
  bar: HTMLElement,
  onDone?: () => void
): Promise<void> {
  const bridge = getBridge();
  if (!bridge?.installUpdate) return;
  for (const button of actions.querySelectorAll('button')) {
    button.disabled = true;
  }
  status.classList.remove('hidden', 'is-error');
  status.textContent = ds('updateInstalling', { pct: 0 });
  bar.parentElement?.classList.remove('hidden');

  const off = bridge.onUpdateProgress?.(({ received, total, delta }) => {
    const pct = total > 0 ? Math.min(100, (received / total) * 100) : 0;
    bar.style.width = `${pct.toFixed(1)}%`;
    if (total > 0) {
      const done = (received / (1024 * 1024)).toFixed(1);
      const totalMb = (total / (1024 * 1024)).toFixed(1);
      status.textContent = ds(
        delta ? 'updateInstallingDelta' : 'updateInstallingFull',
        { pct: pct.toFixed(0), done, total: totalMb }
      );
    } else {
      status.textContent = ds('updateInstalling', { pct: pct.toFixed(0) });
    }
  });
  try {
    await bridge.checkForUpdate();
    const outcome = await bridge.installUpdate();
    if (outcome.ok !== false) {
      status.textContent = ds('updateRestarting');
      return;
    }
    if (outcome.error === 'manual') {
      window.open(result.url, '_blank', 'noopener');
      onDone?.();
      return;
    }
    status.classList.add('is-error');
    status.textContent = ds(
      outcome.error === 'verify' ? 'updateVerifyFailed' : 'updateInstallFailed'
    );
  } catch (e) {
    console.warn('[Desktop] Update failed:', e);
    status.classList.add('is-error');
    status.textContent = ds('updateInstallFailed');
  } finally {
    off?.();
  }
  bar.parentElement?.classList.add('hidden');
  for (const button of actions.querySelectorAll('button')) {
    button.disabled = false;
  }
}

/** Full modal dialog (used when clicking status bar badge or About/Settings check). */
export function showUpdateDialog(result: ShownResult): void {
  closeToast(false);
  if (document.getElementById(DIALOG_ID)) return;
  const overlay = el('div', 'desktop-update-dialog');
  overlay.id = DIALOG_ID;
  overlay.dataset.noTranslate = '';
  const box = el('div', 'desktop-update-box');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', 'true');
  box.setAttribute('aria-labelledby', 'desktop-update-title');

  const head = el('div', 'desktop-update-head');
  const logo = el('img', 'desktop-update-logo');
  logo.src = `${import.meta.env.BASE_URL}images/dve-pdf-logo.png`;
  logo.alt = '';
  const titles = el('div', 'min-w-0 flex-1');
  const titleRow = el('div', 'flex flex-wrap items-center gap-2');
  const title = el('h2', 'desktop-update-title', 'DVE-PDF');
  title.id = 'desktop-update-title';
  titleRow.append(
    title,
    el('span', 'desktop-update-badge', ds('updateBadge'))
  );
  titles.append(
    titleRow,
    el(
      'p',
      'desktop-update-versions',
      ds('updateVersions', { current: result.current, latest: result.latest })
    )
  );
  const close = el('button', 'desktop-update-close');
  close.type = 'button';
  close.title = ds('updateClose');
  close.setAttribute('aria-label', ds('updateClose'));
  close.append(el('i', 'ph ph-x'));
  close.addEventListener('click', closeDialog);
  head.append(logo, titles, close);

  const text = el(
    'p',
    'desktop-update-text',
    ds('updateText', { latest: result.latest })
  );
  const notesBox = renderNotesBox(result.notes);
  const track = el('div', 'desktop-update-track hidden');
  const bar = el('div', 'desktop-update-bar');
  track.append(bar);
  const status = el('p', 'desktop-update-status hidden');

  const foot = el('div', 'desktop-update-foot');
  const whatsNew = el('a', 'desktop-update-link', ds('updateWhatsNew'));
  whatsNew.href = result.url;
  whatsNew.target = '_blank';
  whatsNew.rel = 'noopener noreferrer';
  const actions = el('div', 'flex flex-wrap gap-2');
  const later = el('button', 'desktop-update-later', ds('updateLater'));
  later.type = 'button';
  later.addEventListener('click', closeDialog);
  const canInstall = !!result.canInstall && !!getBridge()?.installUpdate;
  const update = el(
    'button',
    'desktop-update-primary',
    ds(canInstall ? 'updateInstall' : 'updateDownload')
  );
  update.type = 'button';
  update.addEventListener('click', () => {
    if (canInstall) void install(result, actions, status, bar, closeDialog);
    else {
      window.open(result.url, '_blank', 'noopener');
      closeDialog();
    }
  });
  actions.append(later, update);
  foot.append(whatsNew, actions);

  box.append(head, text);
  if (notesBox) box.append(notesBox);
  box.append(track, status, foot);
  overlay.append(box);
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !update.disabled) closeDialog();
  });
  document.body.append(overlay);
  update.focus();
}

/** Compact corner popup shown on startup or in-place menu check when a newer release exists. */
export function showUpdateToast(result: ShownResult): void {
  closeToast(false);
  const toast = el('div', 'desktop-update-toast');
  toast.id = TOAST_ID;
  toast.dataset.noTranslate = '';
  toast.setAttribute('role', 'dialog');
  toast.setAttribute('aria-label', ds('updateToastTitle'));

  const head = el('div', 'flex items-start gap-3');
  const logo = el('img', 'h-9 w-9 flex-shrink-0 rounded-lg');
  logo.src = `${import.meta.env.BASE_URL}images/dve-pdf-logo.png`;
  logo.alt = '';
  const meta = el('div', 'min-w-0 flex-1');
  const titleRow = el('div', 'flex items-center gap-2');
  titleRow.append(
    el('span', 'text-sm font-semibold text-white', ds('updateToastTitle')),
    el('span', 'desktop-update-badge', `v${result.latest}`)
  );
  meta.append(
    titleRow,
    el(
      'p',
      'mt-0.5 font-mono text-xs text-gray-400',
      ds('updateVersions', { current: result.current, latest: result.latest })
    )
  );
  const closeBtn = el('button', 'desktop-update-close');
  closeBtn.type = 'button';
  closeBtn.title = ds('updateClose');
  closeBtn.setAttribute('aria-label', ds('updateClose'));
  closeBtn.append(el('i', 'ph ph-x'));
  closeBtn.addEventListener('click', () => closeToast(true));
  head.append(logo, meta, closeBtn);

  const notesBox = renderNotesBox(result.notes);
  const track = el('div', 'desktop-update-track hidden');
  const bar = el('div', 'desktop-update-bar');
  track.append(bar);
  const status = el('p', 'desktop-update-status hidden');

  const foot = el(
    'div',
    'mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-gray-700 pt-3'
  );
  const whatsNew = el(
    'a',
    'text-xs font-medium text-indigo-400 underline underline-offset-2 hover:text-indigo-300',
    ds('updateWhatsNew')
  );
  whatsNew.href = result.url;
  whatsNew.target = '_blank';
  whatsNew.rel = 'noopener noreferrer';

  const actions = el('div', 'flex items-center gap-2');
  const later = el(
    'button',
    'rounded-md border border-gray-600 px-2.5 py-1 text-xs font-medium text-gray-200 hover:bg-gray-700 hover:text-white disabled:opacity-50',
    ds('updateLater')
  );
  later.type = 'button';
  later.addEventListener('click', () => closeToast(true));

  const canInstall = !!result.canInstall && !!getBridge()?.installUpdate;
  const primary = el(
    'button',
    'desktop-update-primary !px-3 !py-1 !text-xs',
    ds(canInstall ? 'updateNow' : 'updateDownload')
  );
  primary.type = 'button';
  primary.addEventListener('click', () => {
    if (canInstall) {
      void install(result, actions, status, bar, () => closeToast(false));
    } else {
      window.open(result.url, '_blank', 'noopener');
      closeToast(false);
    }
  });
  actions.append(later, primary);
  foot.append(whatsNew, actions);

  toast.append(head);
  if (notesBox) toast.append(notesBox);
  toast.append(track, status, foot);
  document.body.append(toast);
}

/** Runs an in-place check right on the current page (called from Help -> Check for Updates). */
export async function runInteractiveUpdateCheck(): Promise<void> {
  const bridge = getBridge();
  if (!bridge) return;

  closeToast(false);
  const toast = el('div', 'desktop-update-toast');
  toast.id = TOAST_ID;
  toast.dataset.noTranslate = '';

  const row = el('div', 'flex items-center justify-between gap-3');
  const info = el('div', 'flex min-w-0 flex-1 items-center gap-2.5');
  const icon = el('i', 'ph ph-arrows-clockwise text-lg text-indigo-400');
  const msg = el('span', 'text-xs font-medium text-gray-200', ds('updateChecking'));
  info.append(icon, msg);
  const closeBtn = el('button', 'desktop-update-close');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', ds('updateClose'));
  closeBtn.append(el('i', 'ph ph-x'));
  closeBtn.addEventListener('click', () => closeToast(false));
  row.append(info, closeBtn);
  toast.append(row);
  document.body.append(toast);

  const autoDismiss = () => {
    setTimeout(() => {
      if (document.getElementById(TOAST_ID) === toast) {
        toast.remove();
      }
    }, 5000);
  };

  try {
    const result = await bridge.checkForUpdate();
    rememberUpdateResult(result);
    if (result.ok && result.newer) {
      showStatusLink({
        current: result.current,
        latest: result.latest,
        newer: result.newer,
        url: result.url,
        canInstall: result.canInstall,
        notes: result.notes,
        time: Date.now(),
      });
      showUpdateToast(result);
      return;
    }
    if (result.ok === false) {
      icon.className = 'ph ph-warning-circle text-lg text-yellow-400';
      msg.textContent = ds(
        result.error === 'no-release' ? 'updateNoRelease' : 'updateFailed'
      );
    } else {
      icon.className = 'ph ph-check-circle text-lg text-emerald-400';
      msg.textContent = ds('updateLatest', { current: result.current });
    }
    autoDismiss();
  } catch {
    icon.className = 'ph ph-warning-circle text-lg text-yellow-400';
    msg.textContent = ds('updateFailed');
    autoDismiss();
  }
}

/** Status bar, every page: "Version x.y.z available" beside the version. */
function showStatusLink(result: StoredResult): void {
  const version = document.getElementById('app-version');
  if (!version || document.getElementById('desktop-update-status')) return;
  const link = document.createElement('a');
  link.id = 'desktop-update-status';
  link.className = 'desktop-update-status';
  link.href = result.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.title = ds('updateStatusHint', { current: result.current });
  link.dataset.noTranslate = '';
  link.addEventListener('click', (e) => {
    e.preventDefault();
    showUpdateToast(result);
  });
  const icon = document.createElement('i');
  icon.className = 'ph ph-arrow-circle-up';
  const badge = document.createElement('span');
  badge.className =
    'inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold leading-none text-white';
  badge.textContent = '1';
  const text = document.createElement('span');
  text.textContent = ds('updateStatus', { latest: result.latest });
  link.append(icon, badge, text);
  (version.parentElement ?? version).after(link);
}

/**
 * When a newer release is out: adds the status-bar link on every page and
 * shows a compact corner popup unless snoozed for the day.
 */
export async function initUpdateBanner(): Promise<void> {
  if (!autoUpdateEnabled()) return;
  const result = await latestResult();
  if (!result?.newer) return;
  showStatusLink(result);
  const snoozedUntil = Number(getStoredItem(SNOOZE_KEY)) || 0;
  if (Date.now() >= snoozedUntil) showUpdateToast(result);
}
