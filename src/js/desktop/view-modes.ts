/**
 * Microsoft Word-style View Modes & Zoom bar anchored to the bottom-right of
 * the desktop status bar (#desktop-statusbar).
 *
 * Works automatically on any desktop page that embeds a PDF.js viewer iframe
 * (both "Đọc PDF" / view-pdf and "Ký & Ý kiến PDF" / sign-pdf):
 *  - Read Mode (Chế độ đọc): distraction-free reading with hidden chrome,
 *    automatic book/fit-page scaling, subtle edge page-turn chevrons, and Esc
 *    to exit back to the previous layout.
 *  - Single Page / Print Layout (Một trang): standard vertical scroll.
 *  - Two-Page Spread (Xem hai trang song song): side-by-side book view.
 *  - Single Page Fit (Xem trọn từng trang): page-by-page fitted view.
 *  - Full Screen Presentation (Toàn màn hình).
 *  - Smooth zoom slider (25%–300%) + quick zoom toggle button.
 */
import { VIEWER_TABS_EVENT } from '../logic/view-pdf-events.js';
import { ds } from './strings.js';

// PDF.js ScrollMode and SpreadMode enum values (viewer.mjs).
const SCROLL_VERTICAL = 0;
const SCROLL_PAGE = 3;
const SPREAD_NONE = 0;
const SPREAD_ODD = 1;

const ZOOM_MIN = 25;
const ZOOM_MAX = 300;
const ZOOM_STEP = 10;

type ActiveViewMode = 'read' | 'single' | 'two-pages' | 'page-fit';

interface PdfJsViewer {
  currentScale: number;
  currentScaleValue: string;
  scrollMode: number;
  spreadMode: number;
  pagesCount?: number;
}

interface PdfJsSidebar {
  isOpen: boolean;
  active: number;
  close(): void;
  switchView(view: number, forceOpen?: boolean): void;
}

interface PdfJsEventBus {
  on(name: string, listener: (event: Record<string, unknown>) => void): void;
  dispatch?(name: string, data?: Record<string, unknown>): void;
}

interface PdfJsApp {
  initializedPromise?: Promise<void>;
  eventBus?: PdfJsEventBus;
  pdfViewer?: PdfJsViewer;
  pdfSidebar?: PdfJsSidebar;
  page?: number;
  pagesCount?: number;
  zoomIn?: () => void;
  zoomOut?: () => void;
}

type PdfJsWindow = Window & { PDFViewerApplication?: PdfJsApp };

interface SavedPreReadState {
  spreadMode: number;
  scrollMode: number;
  scaleValue: string;
  sidebarWasOpen: boolean;
  sidebarView: number;
}

const IFRAME_READ_STYLE_ID = 'dve-read-mode-iframe-style';
const IFRAME_READ_CSS = `
html.dve-iframe-read-mode .toolbar,
html.dve-iframe-read-mode #findbar,
html.dve-iframe-read-mode #secondaryToolbar {
  display: none !important;
}
html.dve-iframe-read-mode #sidebarContainer,
html.dve-iframe-read-mode #viewerContainer {
  inset-block-start: 0 !important;
}
html.dve-iframe-read-mode #viewerContainer {
  padding-inline: 52px;
  box-sizing: border-box;
}
`;

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function findActiveViewerIframe(): HTMLIFrameElement | null {
  // 1. View PDF page (multi-tab)
  const viewerPanel = document.getElementById('viewer-panel');
  if (viewerPanel && !viewerPanel.classList.contains('hidden')) {
    const active = viewerPanel.querySelector<HTMLIFrameElement>(
      '#pdf-viewer-container iframe:not(.pdf-view-frame-hidden)'
    );
    if (active) return active;
  }

  // 2. Sign PDF page
  const signEditor = document.getElementById('signature-editor');
  if (signEditor && !signEditor.classList.contains('hidden')) {
    const signIframe = signEditor.querySelector<HTMLIFrameElement>(
      '#canvas-container-sign iframe'
    );
    if (signIframe) return signIframe;
  }

  return null;
}

function getApp(iframe: HTMLIFrameElement | null): PdfJsApp | null {
  if (!iframe) return null;
  try {
    return (iframe.contentWindow as PdfJsWindow | null)?.PDFViewerApplication ?? null;
  } catch {
    return null;
  }
}

function ensureReadModeIframeStyle(doc: Document | null): void {
  if (!doc || !doc.head || doc.getElementById(IFRAME_READ_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = IFRAME_READ_STYLE_ID;
  style.textContent = IFRAME_READ_CSS;
  doc.head.append(style);
}

function setSpreadMode(iframe: HTMLIFrameElement, mode: number): void {
  const app = getApp(iframe);
  if (!app?.pdfViewer) return;
  if (app.pdfViewer.spreadMode !== mode) {
    app.pdfViewer.spreadMode = mode;
  }
}

function setScrollMode(iframe: HTMLIFrameElement, mode: number): void {
  const app = getApp(iframe);
  if (!app?.pdfViewer) return;
  if (app.pdfViewer.scrollMode !== mode) {
    app.pdfViewer.scrollMode = mode;
  }
}

function refitViewer(iframe: HTMLIFrameElement, scaleValue?: string): void {
  const app = getApp(iframe);
  const viewer = app?.pdfViewer;
  if (!viewer) return;
  window.requestAnimationFrame(() => {
    window.requestAnimationFrame(() => {
      if (scaleValue) {
        viewer.currentScaleValue = scaleValue;
      } else {
        const current = viewer.currentScaleValue;
        if (
          current === 'auto' ||
          current === 'page-fit' ||
          current === 'page-width'
        ) {
          viewer.currentScaleValue = current;
        }
      }
      iframe.contentWindow?.dispatchEvent(new Event('resize'));
    });
  });
}

export function initDesktopViewModes(): void {
  const statusbar = document.getElementById('desktop-statusbar');
  if (!statusbar || document.getElementById('desktop-view-modes')) return;

  // ---- Status bar bottom-right controls (Word layout) ----
  const bar = make('div', 'desktop-view-modes hidden');
  bar.id = 'desktop-view-modes';
  bar.dataset.noTranslate = '';

  const pageLabel = make('span', 'desktop-vm-pages');

  const modeGroup = make('div', 'desktop-vm-group');
  modeGroup.setAttribute('role', 'group');

  const makeModeBtn = (
    mode: ActiveViewMode | 'fullscreen',
    iconName: string,
    title: string
  ): HTMLButtonElement => {
    const btn = make('button', 'desktop-vm-btn');
    btn.type = 'button';
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.dataset.viewMode = mode;
    btn.append(make('i', `ph ph-${iconName}`));
    return btn;
  };

  const btnRead = makeModeBtn('read', 'book-open', ds('viewModeRead'));
  const btnSingle = makeModeBtn('single', 'file-text', ds('viewModeSingle'));
  const btnTwo = makeModeBtn('two-pages', 'columns', ds('viewModeTwoPages'));
  const btnPageFit = makeModeBtn(
    'page-fit',
    'frame-corners',
    ds('viewModePageFit')
  );
  const btnFullscreen = makeModeBtn(
    'fullscreen',
    'presentation',
    ds('viewModeFullscreen')
  );
  modeGroup.append(btnRead, btnSingle, btnTwo, btnPageFit, btnFullscreen);

  const divider = make('span', 'desktop-vm-divider');

  const zoomGroup = make('div', 'desktop-vm-zoom');
  const btnZoomOut = make('button', 'desktop-vm-btn desktop-vm-zoom-btn');
  btnZoomOut.type = 'button';
  btnZoomOut.title = ds('viewModeZoomOut');
  btnZoomOut.setAttribute('aria-label', ds('viewModeZoomOut'));
  btnZoomOut.append(make('i', 'ph ph-minus'));

  const slider = make('input', 'desktop-vm-slider');
  slider.type = 'range';
  slider.min = String(ZOOM_MIN);
  slider.max = String(ZOOM_MAX);
  slider.step = '5';
  slider.value = '100';
  slider.setAttribute('aria-label', ds('printZoom'));

  const btnZoomIn = make('button', 'desktop-vm-btn desktop-vm-zoom-btn');
  btnZoomIn.type = 'button';
  btnZoomIn.title = ds('viewModeZoomIn');
  btnZoomIn.setAttribute('aria-label', ds('viewModeZoomIn'));
  btnZoomIn.append(make('i', 'ph ph-plus'));

  const btnZoomPct = make('button', 'desktop-vm-pct', '100%');
  btnZoomPct.type = 'button';
  btnZoomPct.title = ds('viewModeZoomReset');

  zoomGroup.append(btnZoomOut, slider, btnZoomIn, btnZoomPct);
  bar.append(pageLabel, modeGroup, divider, zoomGroup);
  statusbar.append(bar);

  // ---- Floating Read Mode overlay controls (prev/next arrows + subtle exit pill) ----
  const readExitBtn = make('button', 'dve-read-exit hidden');
  readExitBtn.type = 'button';
  readExitBtn.dataset.noTranslate = '';
  readExitBtn.title = ds('viewModeExitRead');
  readExitBtn.append(
    make('i', 'ph ph-x'),
    make('span', '', ds('viewModeExitRead'))
  );

  const readPrevBtn = make('button', 'dve-read-nav dve-read-nav-prev hidden');
  readPrevBtn.type = 'button';
  readPrevBtn.dataset.noTranslate = '';
  readPrevBtn.title = ds('viewModePrevPage');
  readPrevBtn.setAttribute('aria-label', ds('viewModePrevPage'));
  readPrevBtn.append(make('i', 'ph ph-caret-left'));

  const readNextBtn = make('button', 'dve-read-nav dve-read-nav-next hidden');
  readNextBtn.type = 'button';
  readNextBtn.dataset.noTranslate = '';
  readNextBtn.title = ds('viewModeNextPage');
  readNextBtn.setAttribute('aria-label', ds('viewModeNextPage'));
  readNextBtn.append(make('i', 'ph ph-caret-right'));

  document.body.append(readExitBtn, readPrevBtn, readNextBtn);

  // ---- State ----
  let activeIframe: HTMLIFrameElement | null = null;
  let readMode = false;
  let savedBeforeRead: SavedPreReadState | null = null;
  const boundIframes = new WeakSet<HTMLIFrameElement>();

  function setReadOverlayVisible(shown: boolean): void {
    readExitBtn.classList.toggle('hidden', !shown);
    readPrevBtn.classList.toggle('hidden', !shown);
    readNextBtn.classList.toggle('hidden', !shown);
  }

  function stepPage(delta: number): void {
    const app = getApp(activeIframe);
    if (!app || typeof app.page !== 'number' || typeof app.pagesCount !== 'number') {
      return;
    }
    const isTwoPages = (app.pdfViewer?.spreadMode ?? SPREAD_NONE) !== SPREAD_NONE;
    const step = isTwoPages ? delta * 2 : delta;
    const target = Math.max(1, Math.min(app.pagesCount, app.page + step));
    if (target !== app.page) {
      app.page = target;
    } else if (isTwoPages && delta > 0 && app.page < app.pagesCount) {
      app.page = app.pagesCount;
    } else if (isTwoPages && delta < 0 && app.page > 1) {
      app.page = 1;
    }
    syncUi();
  }

  function enterReadMode(): void {
    const iframe = activeIframe;
    if (!iframe) return;
    const app = getApp(iframe);
    const viewer = app?.pdfViewer;
    const doc = iframe.contentDocument;

    if (!readMode) {
      savedBeforeRead = {
        spreadMode: viewer?.spreadMode ?? SPREAD_NONE,
        scrollMode: viewer?.scrollMode ?? SCROLL_VERTICAL,
        scaleValue: viewer?.currentScaleValue || 'auto',
        sidebarWasOpen: Boolean(app?.pdfSidebar?.isOpen),
        sidebarView: app?.pdfSidebar?.active ?? 1,
      };
    }

    readMode = true;
    document.body.classList.add('dve-read-mode');
    setReadOverlayVisible(true);

    if (doc) {
      ensureReadModeIframeStyle(doc);
      doc.documentElement.classList.add('dve-iframe-read-mode');
    }
    if (app?.pdfSidebar?.isOpen) {
      app.pdfSidebar.close();
    }

    // Word Read Mode layout: two pages side-by-side on wide windows when
    // document has 2+ pages, single fitted page otherwise.
    const total = app?.pagesCount ?? viewer?.pagesCount ?? 1;
    const useTwo = total > 1 && window.innerWidth >= 1050;
    setScrollMode(iframe, SCROLL_VERTICAL);
    setSpreadMode(iframe, useTwo ? SPREAD_ODD : SPREAD_NONE);
    refitViewer(iframe, 'page-fit');
    syncUi();
  }

  function exitReadMode(restoreLayout = true): void {
    if (!readMode) return;
    readMode = false;
    document.body.classList.remove('dve-read-mode');
    setReadOverlayVisible(false);

    // Clear iframe read-mode class on all viewer iframes
    for (const frame of document.querySelectorAll<HTMLIFrameElement>(
      '#pdf-viewer-container iframe, #canvas-container-sign iframe'
    )) {
      try {
        frame.contentDocument?.documentElement.classList.remove(
          'dve-iframe-read-mode'
        );
      } catch {
        // Ignore inaccessible frames
      }
    }

    const iframe = activeIframe;
    const saved = savedBeforeRead;
    savedBeforeRead = null;

    if (iframe && saved) {
      const app = getApp(iframe);
      if (saved.sidebarWasOpen && app?.pdfSidebar && !app.pdfSidebar.isOpen) {
        app.pdfSidebar.switchView(saved.sidebarView || 1, true);
      }
      if (restoreLayout) {
        setScrollMode(iframe, saved.scrollMode);
        setSpreadMode(iframe, saved.spreadMode);
        refitViewer(iframe, saved.scaleValue || 'auto');
      }
    }
    syncUi();
  }

  function applyMode(mode: ActiveViewMode): void {
    const iframe = activeIframe;
    if (!iframe) return;

    if (mode === 'read') {
      if (readMode) exitReadMode(true);
      else enterReadMode();
      return;
    }

    if (readMode) {
      exitReadMode(false);
    }

    if (mode === 'single') {
      setScrollMode(iframe, SCROLL_VERTICAL);
      setSpreadMode(iframe, SPREAD_NONE);
      refitViewer(iframe, 'auto');
    } else if (mode === 'two-pages') {
      setScrollMode(iframe, SCROLL_VERTICAL);
      setSpreadMode(iframe, SPREAD_ODD);
      refitViewer(iframe, 'page-fit');
    } else if (mode === 'page-fit') {
      setSpreadMode(iframe, SPREAD_NONE);
      setScrollMode(iframe, SCROLL_PAGE);
      refitViewer(iframe, 'page-fit');
    }
    syncUi();
  }

  function detectCurrentMode(): ActiveViewMode {
    if (readMode) return 'read';
    const viewer = getApp(activeIframe)?.pdfViewer;
    if (!viewer) return 'single';
    if (viewer.spreadMode !== SPREAD_NONE) return 'two-pages';
    if (viewer.scrollMode === SCROLL_PAGE) return 'page-fit';
    return 'single';
  }

  function syncUi(): void {
    const hasViewer = Boolean(activeIframe);
    bar.classList.toggle('hidden', !hasViewer);
    if (!hasViewer) {
      if (readMode) exitReadMode(false);
      return;
    }

    const mode = detectCurrentMode();
    btnRead.setAttribute('aria-pressed', String(mode === 'read'));
    btnSingle.setAttribute('aria-pressed', String(mode === 'single'));
    btnTwo.setAttribute('aria-pressed', String(mode === 'two-pages'));
    btnPageFit.setAttribute('aria-pressed', String(mode === 'page-fit'));

    const app = getApp(activeIframe);
    const viewer = app?.pdfViewer;
    if (viewer && Number.isFinite(viewer.currentScale)) {
      const pct = Math.round(viewer.currentScale * 100);
      const clamped = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, pct));
      if (document.activeElement !== slider) {
        slider.value = String(clamped);
      }
      btnZoomPct.textContent = `${pct}%`;
    }

    if (
      app &&
      typeof app.page === 'number' &&
      typeof app.pagesCount === 'number' &&
      app.pagesCount > 0
    ) {
      pageLabel.textContent = ds('viewModePageIndicator', {
        page: app.page,
        total: app.pagesCount,
      });
      readPrevBtn.disabled = app.page <= 1;
      const isTwo = (viewer?.spreadMode ?? SPREAD_NONE) !== SPREAD_NONE;
      readNextBtn.disabled = isTwo
        ? app.page >= app.pagesCount - 1 && app.page % 2 === 1
          ? true
          : app.page >= app.pagesCount
        : app.page >= app.pagesCount;
    } else {
      pageLabel.textContent = '';
    }
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (!readMode) return;
    const target = e.target as HTMLElement | null;
    const isEditing =
      target?.isContentEditable ||
      target?.tagName === 'INPUT' ||
      target?.tagName === 'TEXTAREA' ||
      target?.tagName === 'SELECT';

    if (e.key === 'Escape') {
      if (document.fullscreenElement) return;
      e.preventDefault();
      e.stopPropagation();
      exitReadMode(true);
      return;
    }
    if (isEditing) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      e.preventDefault();
      stepPage(1);
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      stepPage(-1);
    }
  }

  function bindIframe(iframe: HTMLIFrameElement): void {
    if (boundIframes.has(iframe)) return;
    boundIframes.add(iframe);

    const attach = () => {
      const app = getApp(iframe);
      const win = iframe.contentWindow;
      const doc = iframe.contentDocument;
      if (!app || !win) return;

      win.addEventListener('keydown', handleKeydown, true);

      const subscribe = () => {
        const bus = app.eventBus;
        if (!bus) return;
        const onUpdate = () => {
          if (iframe === activeIframe) syncUi();
        };
        bus.on('pagesinit', onUpdate);
        bus.on('scalechanging', onUpdate);
        bus.on('spreadmodechanged', onUpdate);
        bus.on('scrollmodechanged', onUpdate);
        bus.on('pagechanging', onUpdate);
        bus.on('presentationmodechanged', onUpdate);
        if (readMode && iframe === activeIframe && doc) {
          ensureReadModeIframeStyle(doc);
          doc.documentElement.classList.add('dve-iframe-read-mode');
        }
        if (iframe === activeIframe) syncUi();
      };

      if (app.initializedPromise) {
        void app.initializedPromise.then(subscribe);
      } else {
        subscribe();
      }
    };

    iframe.addEventListener('load', attach);
    if (getApp(iframe)) attach();
  }

  function refreshActiveIframe(): void {
    const next = findActiveViewerIframe();
    if (next !== activeIframe) {
      // If user switches tab while in Read Mode, apply Read Mode to the new tab
      const wasInRead = readMode;
      if (wasInRead && activeIframe) {
        try {
          activeIframe.contentDocument?.documentElement.classList.remove(
            'dve-iframe-read-mode'
          );
        } catch {
          // ignore
        }
      }
      activeIframe = next;
      if (activeIframe) {
        bindIframe(activeIframe);
        if (wasInRead) {
          const doc = activeIframe.contentDocument;
          if (doc) {
            ensureReadModeIframeStyle(doc);
            doc.documentElement.classList.add('dve-iframe-read-mode');
          }
          refitViewer(activeIframe, 'page-fit');
        }
      } else if (readMode) {
        exitReadMode(false);
      }
    }
    syncUi();
  }

  // ---- Button handlers ----
  btnRead.addEventListener('click', () => applyMode('read'));
  btnSingle.addEventListener('click', () => applyMode('single'));
  btnTwo.addEventListener('click', () => applyMode('two-pages'));
  btnPageFit.addEventListener('click', () => applyMode('page-fit'));
  btnFullscreen.addEventListener('click', () => {
    const iframe = activeIframe;
    if (!iframe) return;
    const doc = iframe.contentDocument;
    const presBtn = doc?.getElementById('presentationMode');
    if (presBtn) {
      presBtn.click();
    } else {
      getApp(iframe)?.eventBus?.dispatch?.('presentationmode', {});
    }
  });

  btnZoomOut.addEventListener('click', () => {
    const viewer = getApp(activeIframe)?.pdfViewer;
    if (!viewer) return;
    const next = Math.max(
      ZOOM_MIN,
      Math.round((viewer.currentScale * 100 - ZOOM_STEP) / 5) * 5
    );
    viewer.currentScaleValue = String(next / 100);
    syncUi();
  });

  btnZoomIn.addEventListener('click', () => {
    const viewer = getApp(activeIframe)?.pdfViewer;
    if (!viewer) return;
    const next = Math.min(
      ZOOM_MAX,
      Math.round((viewer.currentScale * 100 + ZOOM_STEP) / 5) * 5
    );
    viewer.currentScaleValue = String(next / 100);
    syncUi();
  });

  slider.addEventListener('input', () => {
    const viewer = getApp(activeIframe)?.pdfViewer;
    if (!viewer) return;
    const pct = Number(slider.value);
    if (Number.isFinite(pct) && pct >= ZOOM_MIN && pct <= ZOOM_MAX) {
      viewer.currentScaleValue = String(pct / 100);
      btnZoomPct.textContent = `${pct}%`;
    }
  });

  btnZoomPct.addEventListener('click', () => {
    const viewer = getApp(activeIframe)?.pdfViewer;
    if (!viewer) return;
    const cur = viewer.currentScaleValue;
    if (cur === 'page-width') viewer.currentScaleValue = 'page-fit';
    else if (cur === 'page-fit') viewer.currentScaleValue = '1';
    else viewer.currentScaleValue = 'page-width';
    syncUi();
  });

  readExitBtn.addEventListener('click', () => exitReadMode(true));
  readPrevBtn.addEventListener('click', () => stepPage(-1));
  readNextBtn.addEventListener('click', () => stepPage(1));

  window.addEventListener('keydown', handleKeydown, true);
  document.addEventListener(VIEWER_TABS_EVENT, () => refreshActiveIframe());

  // Watch DOM changes so opening/closing PDFs in view-pdf or sign-pdf is instant.
  const observer = new MutationObserver(() => refreshActiveIframe());
  const watchTargets = [
    document.getElementById('viewer-panel'),
    document.getElementById('pdf-viewer-container'),
    document.getElementById('signature-editor'),
    document.getElementById('canvas-container-sign'),
  ].filter((n): n is HTMLElement => Boolean(n));

  for (const target of watchTargets) {
    observer.observe(target, {
      attributes: true,
      attributeFilter: ['class'],
      childList: true,
    });
  }

  refreshActiveIframe();
}
