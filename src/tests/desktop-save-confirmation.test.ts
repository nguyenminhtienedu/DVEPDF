import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

function mountAlertDom(): HTMLElement {
  document.body.innerHTML = `
    <div id="alert-modal" class="hidden">
      <h3 id="alert-title"></h3>
      <p id="alert-message"></p>
      <button id="alert-ok" type="button">OK</button>
    </div>
  `;
  return document.getElementById('alert-modal')!;
}

describe('desktop save confirmation gating', () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    URL.createObjectURL = vi.fn(() => 'blob:mock-pdf');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    delete (window as unknown as Record<string, unknown>).bentoDesktop;
    document.body.innerHTML = '';
  });

  it('suppresses premature success modal immediately after downloadFile on desktop', async () => {
    const modal = mountAlertDom();
    (window as unknown as Record<string, unknown>).bentoDesktop = {};

    const helpers = await import('../js/utils/helpers.js');
    const ui = await import('../js/ui.js');
    helpers.resetDesktopDownloadTracking();

    const callback = vi.fn();
    helpers.downloadFile(new Blob(['pdf'], { type: 'application/pdf' }), 'out.pdf');
    ui.showAlert('Success', 'Saved!', 'success', callback);

    expect(modal.classList.contains('hidden')).toBe(true);
    document.getElementById('alert-ok')?.click();
    expect(callback).not.toHaveBeenCalled();
  });

  it('still displays error alerts even right after downloadFile on desktop', async () => {
    const modal = mountAlertDom();
    (window as unknown as Record<string, unknown>).bentoDesktop = {};

    const helpers = await import('../js/utils/helpers.js');
    const ui = await import('../js/ui.js');
    helpers.resetDesktopDownloadTracking();

    helpers.downloadFile(new Blob(['pdf'], { type: 'application/pdf' }), 'out.pdf');
    ui.showAlert('Error', 'Disk full', 'error');

    expect(modal.classList.contains('hidden')).toBe(false);
    expect(modal.dataset.alertType).toBe('error');
  });

  it('displays non-download success alerts on desktop when no recent download occurred', async () => {
    const modal = mountAlertDom();
    (window as unknown as Record<string, unknown>).bentoDesktop = {};

    const helpers = await import('../js/utils/helpers.js');
    const ui = await import('../js/ui.js');
    helpers.resetDesktopDownloadTracking();

    const callback = vi.fn();
    ui.showAlert('Success', 'Settings updated', 'success', callback);

    expect(modal.classList.contains('hidden')).toBe(false);
    document.getElementById('alert-ok')?.click();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('keeps showing success alert after downloadFile in web mode (no bentoDesktop)', async () => {
    const modal = mountAlertDom();
    delete (window as unknown as Record<string, unknown>).bentoDesktop;

    const helpers = await import('../js/utils/helpers.js');
    const ui = await import('../js/ui.js');
    helpers.resetDesktopDownloadTracking();

    const callback = vi.fn();
    helpers.downloadFile(new Blob(['pdf'], { type: 'application/pdf' }), 'out.pdf');
    ui.showAlert('Success', 'Downloaded!', 'success', callback);

    expect(modal.classList.contains('hidden')).toBe(false);
    document.getElementById('alert-ok')?.click();
    expect(callback).toHaveBeenCalledTimes(1);
  });
});
