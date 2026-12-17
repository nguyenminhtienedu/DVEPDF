import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  autoUpdateEnabled,
  runInteractiveUpdateCheck,
  setAutoUpdate,
  showUpdateDialog,
  showUpdateToast,
} from '../js/desktop/update-check';

const RESULT = {
  current: '1.0.5',
  latest: '1.0.6',
  newer: true,
  url: 'https://github.com/nguyenminhtienedu/DVEPDF-releases/releases/tag/1.0.6',
  notes: '- Sửa lỗi in\n- Hỗ trợ ghép ảnh',
};

const dialog = () => document.getElementById('desktop-update-dialog');
const toast = () => document.getElementById('desktop-update-toast');

describe('desktop update dialog', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete window.bentoDesktop;
    localStorage.clear();
    document.body.innerHTML = '';
  });

  it('names both versions and links the release notes', () => {
    showUpdateDialog(RESULT);
    expect(dialog()!.textContent).toContain('1.0.5 → 1.0.6');
    expect(dialog()!.querySelector('a')!.getAttribute('href')).toBe(RESULT.url);
  });

  it('puts the dialog off for a day on Later', () => {
    showUpdateDialog(RESULT);
    dialog()!.querySelector<HTMLElement>('.desktop-update-later')!.click();
    expect(dialog()).toBeNull();
    const until = Number(localStorage.getItem('cit:update-snoozed-until'));
    expect(until - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000);
  });

  it('opens the download page when the app cannot install itself', () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    showUpdateDialog({ ...RESULT, canInstall: false });
    dialog()!.querySelector<HTMLElement>('.desktop-update-primary')!.click();
    expect(open).toHaveBeenCalledWith(RESULT.url, '_blank', 'noopener');
  });

  it('installs when it can, and says so', async () => {
    let resolveInstall: (v: { ok: true }) => void = () => {};
    const installUpdate = vi.fn(
      () => new Promise<{ ok: true }>((r) => (resolveInstall = r))
    );
    window.bentoDesktop = {
      checkForUpdate: vi.fn(async () => ({ ok: true, ...RESULT })),
      installUpdate,
      onUpdateProgress: () => () => {},
    } as unknown as NonNullable<typeof window.bentoDesktop>;
    showUpdateDialog({ ...RESULT, canInstall: true });
    const primary = dialog()!.querySelector<HTMLButtonElement>(
      '.desktop-update-primary'
    )!;
    primary.click();
    await vi.waitFor(() => expect(installUpdate).toHaveBeenCalled());
    expect(primary.disabled).toBe(true);
    resolveInstall({ ok: true });
    await vi.waitFor(() =>
      expect(
        dialog()!.querySelector('.desktop-update-status')!.textContent
      ).not.toMatch(/%/)
    );
  });

  it('defaults auto-update check to enabled and honors toggles', () => {
    expect(autoUpdateEnabled()).toBe(true);
    setAutoUpdate(false);
    expect(autoUpdateEnabled()).toBe(false);
    setAutoUpdate(true);
    expect(autoUpdateEnabled()).toBe(true);
  });

  it('shows compact corner update toast with release notes and installs directly', async () => {
    let resolveInstall: (v: { ok: true }) => void = () => {};
    const installUpdate = vi.fn(
      () => new Promise<{ ok: true }>((r) => (resolveInstall = r))
    );
    window.bentoDesktop = {
      checkForUpdate: vi.fn(async () => ({ ok: true, ...RESULT })),
      installUpdate,
      onUpdateProgress: () => () => {},
    } as unknown as NonNullable<typeof window.bentoDesktop>;

    showUpdateToast({ ...RESULT, canInstall: true });
    expect(toast()).not.toBeNull();
    expect(toast()!.textContent).toContain('1.0.5 → 1.0.6');
    expect(toast()!.textContent).toContain('Sửa lỗi in');
    expect(toast()!.textContent).toContain('Hỗ trợ ghép ảnh');

    toast()!.querySelector<HTMLButtonElement>('.desktop-update-primary')!.click();
    await vi.waitFor(() => expect(installUpdate).toHaveBeenCalled());
    resolveInstall({ ok: true });
  });

  it('checks in-place and opens toast when a newer version is found', async () => {
    window.bentoDesktop = {
      checkForUpdate: vi.fn(async () => ({ ok: true, ...RESULT })),
    } as unknown as NonNullable<typeof window.bentoDesktop>;

    await runInteractiveUpdateCheck();
    expect(toast()).not.toBeNull();
    expect(toast()!.textContent).toContain('1.0.6');
  });
});
