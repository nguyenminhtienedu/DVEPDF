/**
 * Desktop print dialog. Electron has no print preview and the Windows system
 * dialog cannot show one for it, so the app brings its own: rich layout and
 * printer settings on the left, a zoomable sheet preview on the right, and
 * silent printing through Chromium's PDF viewer (or high-DPI raster when
 * requested).
 */
import { getStoredItem, setStoredItem } from '../utils/safe-storage.js';
import {
  getBridge,
  type PrintDuplexMode,
  type PrintPaperSize,
  type PrinterInfo,
} from './bridge.js';
import {
  buildPrintPdf,
  computeBookletSpreads,
  computeNupGrid,
  computeScalePlacement,
  PAPER_POINTS,
  PRINTER_MARGIN_PT,
  resolveSheetSize,
  selectPrintPages,
  type PrintBookletSubset,
  type PrintHandlingMode,
  type PrintOrientation,
  type PrintPageOrder,
  type PrintRangeMode,
  type PrintScaleMode,
  type PrintSubset,
  type PrintWhatMode,
} from './print-layout.js';
import { ds, type DesktopStringKey } from './strings.js';

interface PdfViewport {
  width: number;
  height: number;
}

interface PdfPage {
  rotate: number;
  getViewport(params: { scale: number; rotation?: number }): PdfViewport;
  render(params: {
    canvasContext: CanvasRenderingContext2D;
    viewport: PdfViewport;
    intent?: string;
    annotationMode?: number;
  }): { promise: Promise<void> };
}

interface PdfDocument {
  numPages: number;
  getPage(pageNumber: number): Promise<PdfPage>;
  getData?(): Promise<Uint8Array>;
  saveDocument?(): Promise<Uint8Array>;
  annotationStorage?: { size: number };
}

export interface PrintSource {
  pdfDocument: PdfDocument;
  fontDocument: Document;
  currentPage: number;
  systemPrint: () => void;
}

interface SavedSettings {
  printer?: string;
  collate?: boolean;
  grayscale?: boolean;
  printAsImage?: boolean;
  paper?: PrintPaperSize;
  choosePaperByPdf?: boolean;
  duplex?: PrintDuplexMode;
  orientation?: PrintOrientation;
  autoRotate?: boolean;
  autoCenter?: boolean;
  handling?: PrintHandlingMode;
  scaleMode?: PrintScaleMode;
  customScalePct?: number;
  pagesPerSheet?: number;
  pageOrder?: PrintPageOrder;
  printPageBorder?: boolean;
  bookletSubset?: PrintBookletSubset;
  printWhat?: PrintWhatMode;
}

const SETTINGS_KEY = 'cit:print-settings';
const DIALOG_ID = 'desktop-print-dialog';
const PRINT_ROOT_ID = 'cit-print-root';
const PRINT_STYLE_ID = 'cit-print-style';

const MAX_PRINT_DPI = 300;
const MIN_PRINT_DPI = 200;
const PRINT_PIXEL_BUDGET = 150e6;
const PREVIEW_SCALE = 1.35;
const MAX_CANVAS_SIDE = 5000;
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3] as const;

const FIELD_CLASS =
  'w-full rounded-md border border-gray-600 bg-gray-900 px-2.5 py-1.5 text-xs text-white outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent';
const CARD_CLASS = 'rounded-xl border border-gray-700 bg-gray-900/40 p-3';
const CARD_TITLE_CLASS =
  'mb-2 text-[11px] font-semibold uppercase tracking-wide text-gray-400';
const LABEL_CLASS = 'mb-1 block text-xs font-medium text-gray-300';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = ''
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function loadSettings(): SavedSettings {
  try {
    const parsed = JSON.parse(getStoredItem(SETTINGS_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function select<T extends string>(
  options: Array<[T, string]>,
  value: T
): HTMLSelectElement {
  const node = el('select', FIELD_CLASS);
  for (const [optionValue, label] of options) {
    const option = el('option', '', label);
    option.value = optionValue;
    node.append(option);
  }
  node.value = value;
  return node;
}

function checkboxRow(labelKey: DesktopStringKey, checked: boolean): {
  row: HTMLLabelElement;
  input: HTMLInputElement;
} {
  const row = el(
    'label',
    'inline-flex cursor-pointer select-none items-center gap-1.5 text-xs text-gray-200'
  );
  const input = el(
    'input',
    'h-3.5 w-3.5 flex-shrink-0 cursor-pointer rounded border-gray-600 accent-indigo-600'
  );
  input.type = 'checkbox';
  input.checked = checked;
  row.append(input, el('span', '', ds(labelKey)));
  return { row, input };
}

function radioRow(
  name: string,
  value: string,
  label: string,
  checked: boolean
): { row: HTMLLabelElement; input: HTMLInputElement } {
  const row = el(
    'label',
    'flex cursor-pointer select-none items-center gap-2 text-xs text-gray-200'
  );
  const input = el(
    'input',
    'h-3.5 w-3.5 flex-shrink-0 cursor-pointer accent-indigo-600'
  );
  input.type = 'radio';
  input.name = name;
  input.value = value;
  input.checked = checked;
  row.append(input, el('span', '', label));
  return { row, input };
}

function ptsToMm(pt: number): number {
  return Math.round((pt * 25.4) / 72);
}

async function renderPage(
  fontDocument: Document,
  page: PdfPage,
  scale: number,
  quarterTurn: boolean,
  includeAnnots = true
): Promise<HTMLCanvasElement> {
  const base = page.getViewport({ scale: 1 });
  const longest = Math.max(base.width, base.height) * scale;
  const viewport = page.getViewport({
    scale:
      longest > MAX_CANVAS_SIDE ? (scale * MAX_CANVAS_SIDE) / longest : scale,
    rotation: (page.rotate + (quarterTurn ? 90 : 0)) % 360,
  });
  const canvas = fontDocument.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas is not available');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  // 'display' ensures mobile/iPad annotations without Print flag bit still render when printing annotations.
  await page.render({
    canvasContext: context,
    viewport,
    intent: includeAnnots ? 'display' : 'print',
    ...(includeAnnots ? {} : { annotationMode: 0 }),
  }).promise;
  return canvas;
}

function canvasToUrl(canvas: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(URL.createObjectURL(blob));
      else reject(new Error('Could not encode the page'));
    }, 'image/png');
  });
}

function removePrintRoot(): void {
  const root = document.getElementById(PRINT_ROOT_ID);
  root?.querySelectorAll('img').forEach((img) => URL.revokeObjectURL(img.src));
  root?.remove();
  document.getElementById(PRINT_STYLE_ID)?.remove();
}

export async function openPrintDialog(source: PrintSource): Promise<void> {
  const bridge = getBridge();
  if (!bridge || document.getElementById(DIALOG_ID)) return;

  const { pdfDocument } = source;
  const total = pdfDocument.numPages;
  const saved = loadSettings();

  let printers: PrinterInfo[] = [];
  try {
    printers = await bridge.listPrinters();
  } catch (e) {
    console.error('[Desktop] Could not list printers:', e);
  }

  const overlay = el(
    'div',
    'fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3'
  );
  overlay.id = DIALOG_ID;
  const dialog = el(
    'div',
    'flex h-[min(88vh,740px)] w-[96vw] max-w-[1120px] flex-col overflow-hidden rounded-2xl border border-gray-700 bg-gray-800 shadow-2xl'
  );
  overlay.append(dialog);

  // ------------------------------------------------------------------ Header
  const header = el(
    'div',
    'flex flex-shrink-0 items-center justify-between border-b border-gray-700 px-5 py-3'
  );
  const title = el(
    'h3',
    'flex items-center gap-2 text-base font-semibold text-white'
  );
  title.append(
    el('i', 'ph ph-printer text-lg text-indigo-400'),
    ds('printTitle')
  );
  const closeButton = el(
    'button',
    'rounded-md p-1 text-gray-400 transition-colors hover:bg-gray-700 hover:text-white'
  );
  closeButton.type = 'button';
  closeButton.append(el('i', 'ph ph-x text-lg'));
  header.append(title, closeButton);

  // -------------------------------------------------------------- Top Bar (2 clean rows)
  const topBar = el(
    'div',
    'flex-shrink-0 space-y-2 border-b border-gray-700 bg-gray-900/30 px-5 py-2.5'
  );
  const printerRow = el('div', 'flex items-center gap-2.5');
  const printerSelect = select(
    printers.map((printer): [string, string] => [
      printer.name,
      printer.isDefault
        ? `${printer.displayName} (${ds('printDefault')})`
        : printer.displayName,
    ]),
    ''
  );
  printerSelect.className = `${FIELD_CLASS} min-w-0 flex-1`;
  const preferred =
    printers.find((printer) => printer.name === saved.printer) ??
    printers.find((printer) => printer.isDefault) ??
    printers[0];
  if (preferred) printerSelect.value = preferred.name;

  const propertiesButton = el(
    'button',
    'inline-flex flex-shrink-0 items-center gap-1.5 rounded-md border border-gray-600 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 transition-colors hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-50'
  );
  propertiesButton.type = 'button';
  propertiesButton.title = ds('printPropertiesTitle');
  propertiesButton.append(
    el('i', 'ph ph-sliders text-sm text-indigo-400'),
    ds('printProperties')
  );
  propertiesButton.disabled = printers.length === 0;

  if (printers.length > 0) {
    const printerLabel = el(
      'label',
      'flex min-w-0 flex-1 items-center gap-2 text-xs text-gray-300'
    );
    printerLabel.append(
      el('span', 'whitespace-nowrap font-medium', `${ds('printPrinter')}:`),
      printerSelect
    );
    printerRow.append(printerLabel);
    if (bridge.platform === 'win32' && bridge.openPrinterProperties) {
      printerRow.append(propertiesButton);
    }
  } else {
    printerRow.append(
      el(
        'p',
        'flex-1 rounded-md bg-gray-900 px-3 py-1.5 text-xs text-red-400',
        ds('printNoPrinters')
      )
    );
  }

  const quickOptionsRow = el('div', 'flex flex-wrap items-center gap-4');
  const copiesWrap = el(
    'label',
    'flex items-center gap-1.5 text-xs text-gray-300'
  );
  copiesWrap.append(
    el('span', 'whitespace-nowrap font-medium', `${ds('printCopies')}:`)
  );
  const copiesInput = el('input', `${FIELD_CLASS} !w-16 text-center`);
  copiesInput.type = 'number';
  copiesInput.min = '1';
  copiesInput.max = '999';
  copiesInput.value = '1';
  copiesWrap.append(copiesInput);

  const collateCtrl = checkboxRow('printCollate', saved.collate !== false);
  const grayscaleCtrl = checkboxRow(
    'printAsGrayscale',
    saved.grayscale === true
  );
  const printAsImgCtrl = checkboxRow(
    'printAsImage',
    saved.printAsImage === true
  );
  quickOptionsRow.append(
    copiesWrap,
    collateCtrl.row,
    grayscaleCtrl.row,
    printAsImgCtrl.row
  );
  topBar.append(printerRow, quickOptionsRow);

  // ------------------------------------------------------- Controls (Left)
  const controlsCol = el(
    'div',
    'w-[540px] flex-shrink-0 space-y-3 overflow-y-auto border-r border-gray-700 p-4'
  );

  // --- Card 1: Print Range
  const rangeCard = el('div', CARD_CLASS);
  rangeCard.append(el('div', CARD_TITLE_CLASS, ds('printPages')));
  const rangeCurrent = radioRow(
    'cit-print-range',
    'current',
    ds('printPagesCurrent', { n: source.currentPage }),
    false
  );
  const rangeAll = radioRow(
    'cit-print-range',
    'all',
    ds('printPagesAll', { n: total }),
    true
  );
  const rangeCustom = radioRow(
    'cit-print-range',
    'custom',
    ds('printPagesCustom'),
    false
  );
  const rangeInput = el('input', `${FIELD_CLASS} min-w-0 flex-1 !py-1`);
  rangeInput.type = 'text';
  rangeInput.placeholder = ds('printPagesHint');
  rangeInput.disabled = true;
  const customRow = el('div', 'flex items-center gap-2');
  rangeCustom.row.classList.add('flex-shrink-0');
  customRow.append(rangeCustom.row, rangeInput);
  const rangeError = el('p', 'mt-1 hidden text-[11px] text-red-400');
  rangeError.textContent = ds('printPagesInvalid', { n: total });

  const subsetSelect = select<PrintSubset>(
    [
      ['all', ds('printSubsetAllShort')],
      ['odd', ds('printSubsetOdd')],
      ['even', ds('printSubsetEven')],
    ],
    'all'
  );
  const subsetWrap = el('label', 'mt-2 block');
  subsetWrap.append(
    el('span', LABEL_CLASS, ds('printSubset')),
    subsetSelect
  );
  const reverseCtrl = checkboxRow('printReversePages', false);
  reverseCtrl.row.classList.add('mt-2');

  const rangeList = el('div', 'space-y-1.5');
  rangeList.append(
    rangeCurrent.row,
    rangeAll.row,
    customRow,
    rangeError,
    subsetWrap,
    reverseCtrl.row
  );
  rangeCard.append(rangeList);

  // --- Card 2: Page Options & Duplex
  const duplexCard = el('div', CARD_CLASS);
  duplexCard.append(el('div', CARD_TITLE_CLASS, ds('printPageOptions')));
  const initialDuplex: PrintDuplexMode = saved.duplex ?? 'simplex';
  const duplexEnableCtrl = checkboxRow(
    'printSides',
    initialDuplex !== 'simplex'
  );
  const flipLongRadio = radioRow(
    'cit-duplex-edge',
    'longEdge',
    ds('printLongEdgeShort'),
    initialDuplex !== 'shortEdge'
  );
  const flipShortRadio = radioRow(
    'cit-duplex-edge',
    'shortEdge',
    ds('printShortEdgeShort'),
    initialDuplex === 'shortEdge'
  );
  const duplexSub = el('div', 'ml-5 mt-1.5 space-y-1');
  duplexSub.append(flipLongRadio.row, flipShortRadio.row);

  const autoRotateCtrl = checkboxRow(
    'printAutoRotate',
    saved.autoRotate !== false
  );
  const autoCenterCtrl = checkboxRow(
    'printAutoCenter',
    saved.autoCenter !== false
  );
  const choosePaperByPdfCtrl = checkboxRow(
    'printChoosePaperByPdf',
    saved.choosePaperByPdf === true
  );
  const alignGroup = el(
    'div',
    'mt-2.5 space-y-1.5 border-t border-gray-700 pt-2.5'
  );
  alignGroup.append(
    autoRotateCtrl.row,
    autoCenterCtrl.row,
    choosePaperByPdfCtrl.row
  );
  duplexCard.append(duplexEnableCtrl.row, duplexSub, alignGroup);

  const upperGrid = el('div', 'grid grid-cols-2 gap-3');
  upperGrid.append(rangeCard, duplexCard);

  // --- Card 3: Print Handling (Scale / Multiple / Booklet)
  const handlingCard = el('div', CARD_CLASS);
  handlingCard.append(el('div', CARD_TITLE_CLASS, ds('printHandling')));

  let handlingMode: PrintHandlingMode = saved.handling ?? 'scale';
  const modeTabs = el('div', 'mb-2.5 grid grid-cols-3 gap-1.5');
  const makeModeBtn = (mode: PrintHandlingMode, key: DesktopStringKey) => {
    const btn = el(
      'button',
      'whitespace-nowrap rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors'
    );
    btn.type = 'button';
    btn.textContent = ds(key);
    btn.dataset.mode = mode;
    return btn;
  };
  const btnScale = makeModeBtn('scale', 'printModeScale');
  const btnMultiple = makeModeBtn('multiple', 'printModeMultipleShort');
  const btnBooklet = makeModeBtn('booklet', 'printModeBookletShort');
  modeTabs.append(btnScale, btnMultiple, btnBooklet);

  // Subpanel: Scale
  const panelScale = el('div', 'space-y-1.5');
  const initScaleMode: PrintScaleMode = saved.scaleMode ?? 'fit';
  const scaleNoneRadio = radioRow(
    'cit-scale-mode',
    'none',
    ds('printScaleNone'),
    initScaleMode === 'none'
  );
  const scaleFitRadio = radioRow(
    'cit-scale-mode',
    'fit',
    ds('printFit'),
    initScaleMode === 'fit'
  );
  const scaleShrinkRadio = radioRow(
    'cit-scale-mode',
    'shrink',
    ds('printScaleShrink'),
    initScaleMode === 'shrink'
  );
  const scaleCustomRadio = radioRow(
    'cit-scale-mode',
    'custom',
    ds('printScaleCustom'),
    initScaleMode === 'custom'
  );
  const customScaleInput = el('input', `${FIELD_CLASS} !w-16 !py-1 text-center`);
  customScaleInput.type = 'number';
  customScaleInput.min = '10';
  customScaleInput.max = '400';
  customScaleInput.value = String(saved.customScalePct ?? 100);
  const customScaleRow = el('div', 'flex items-center justify-between gap-2');
  customScaleRow.append(scaleCustomRadio.row, customScaleInput);
  panelScale.append(
    scaleNoneRadio.row,
    scaleFitRadio.row,
    scaleShrinkRadio.row,
    customScaleRow
  );

  // Subpanel: Multiple Pages Per Sheet
  const panelMultiple = el('div', 'hidden space-y-2');
  const pagesPerSheetSelect = select<'2' | '4' | '6' | '9' | '16'>(
    [
      ['2', '2'],
      ['4', '4'],
      ['6', '6'],
      ['9', '9'],
      ['16', '16'],
    ],
    String(
      [2, 4, 6, 9, 16].includes(Number(saved.pagesPerSheet))
        ? saved.pagesPerSheet
        : 4
    ) as '2' | '4' | '6' | '9' | '16'
  );
  const pageOrderSelect = select<PrintPageOrder>(
    [
      ['horizontal', ds('printOrderHorizontal')],
      ['vertical', ds('printOrderVertical')],
    ],
    saved.pageOrder === 'vertical' ? 'vertical' : 'horizontal'
  );
  const borderCtrl = checkboxRow(
    'printPageBorder',
    saved.printPageBorder !== false
  );
  const ppsWrap = el('label', 'block');
  ppsWrap.append(
    el('span', LABEL_CLASS, ds('printPagesPerSheet')),
    pagesPerSheetSelect
  );
  const orderWrap = el('label', 'block');
  orderWrap.append(
    el('span', LABEL_CLASS, ds('printPageOrder')),
    pageOrderSelect
  );
  panelMultiple.append(ppsWrap, orderWrap, borderCtrl.row);

  // Subpanel: Booklet
  const panelBooklet = el('div', 'hidden space-y-2');
  const bookletSubsetSelect = select<PrintBookletSubset>(
    [
      ['both', ds('printBookletBoth')],
      ['front', ds('printBookletFront')],
      ['back', ds('printBookletBack')],
    ],
    saved.bookletSubset ?? 'both'
  );
  const bookletWrap = el('label', 'block');
  bookletWrap.append(
    el('span', LABEL_CLASS, ds('printBookletSubset')),
    bookletSubsetSelect
  );
  panelBooklet.append(bookletWrap);

  handlingCard.append(modeTabs, panelScale, panelMultiple, panelBooklet);

  // --- Card 4: Paper, Orientation & Print What
  const paperCard = el('div', CARD_CLASS);
  paperCard.append(el('div', CARD_TITLE_CLASS, ds('printPaper')));

  const paperSelect = select<PrintPaperSize>(
    (Object.keys(PAPER_POINTS) as PrintPaperSize[]).map((name) => [name, name]),
    saved.paper && saved.paper in PAPER_POINTS ? saved.paper : 'A4'
  );
  const orientationSelect = select<PrintOrientation>(
    [
      ['auto', ds('printAuto')],
      ['portrait', ds('printPortrait')],
      ['landscape', ds('printLandscape')],
    ],
    saved.orientation ?? 'auto'
  );
  const printWhatSelect = select<PrintWhatMode>(
    [
      ['documentAndAnnots', ds('printWhatDocAndAnnotsShort')],
      ['documentOnly', ds('printWhatDocOnlyShort')],
      ['flatten', ds('printWhatFlattenShort')],
    ],
    saved.printWhat ?? 'documentAndAnnots'
  );
  const mkField = (labelKey: DesktopStringKey, ctrl: HTMLElement) => {
    const w = el('label', 'block');
    w.append(el('span', LABEL_CLASS, ds(labelKey)), ctrl);
    return w;
  };
  const paperFields = el('div', 'space-y-2.5');
  paperFields.append(
    mkField('printPaper', paperSelect),
    mkField('printOrientation', orientationSelect),
    mkField('printWhat', printWhatSelect)
  );
  paperCard.append(paperFields);

  const lowerGrid = el('div', 'grid grid-cols-[1.15fr_0.85fr] gap-3');
  lowerGrid.append(handlingCard, paperCard);

  controlsCol.append(upperGrid, lowerGrid);

  // ------------------------------------------------------- Preview (Right)
  const previewCol = el('div', 'flex min-w-0 flex-1 flex-col bg-gray-900');
  const previewHeader = el(
    'div',
    'flex flex-shrink-0 flex-wrap items-center justify-between gap-2 border-b border-gray-700 px-4 py-2 text-[11px] text-gray-300'
  );
  const previewTitleEl = el(
    'span',
    'font-semibold text-gray-200',
    ds('printPreviewTitle')
  );
  const previewMetaEl = el('span', 'text-gray-400 tabular-nums');
  previewHeader.append(previewTitleEl, previewMetaEl);

  // Fixed-height scrollable stage prevents preview size changes from expanding the dialog.
  const stage = el('div', 'min-h-0 flex-1 overflow-auto p-4');
  const stageInner = el(
    'div',
    'flex min-h-full min-w-full items-center justify-center'
  );
  const paper = el('div', 'relative flex-shrink-0 overflow-hidden shadow-xl');
  paper.style.background = '#ffffff';
  paper.style.border = '1px solid rgba(0, 0, 0, 0.18)';
  stageInner.append(paper);
  stage.append(stageInner);

  const pagerBtnClass =
    'rounded-md border border-gray-700 px-2 py-1 text-gray-300 transition-colors hover:bg-gray-800 disabled:opacity-40';
  const prevButton = el('button', pagerBtnClass);
  prevButton.type = 'button';
  prevButton.title = ds('printPrev');
  prevButton.append(el('i', 'ph ph-caret-left text-sm'));
  const pagerLabel = el(
    'span',
    'min-w-[6.5rem] text-center text-xs text-gray-300 tabular-nums'
  );
  const nextButton = el('button', pagerBtnClass);
  nextButton.type = 'button';
  nextButton.title = ds('printNext');
  nextButton.append(el('i', 'ph ph-caret-right text-sm'));

  const pageNav = el('div', 'flex items-center gap-2');
  pageNav.append(prevButton, pagerLabel, nextButton);

  const zoomOutBtn = el('button', pagerBtnClass);
  zoomOutBtn.type = 'button';
  zoomOutBtn.title = ds('printPreviewZoomOut');
  zoomOutBtn.append(el('i', 'ph ph-minus text-xs'));

  const zoomSelect = select<string>(
    [
      ['fit', ds('printPreviewZoomFit')],
      ...ZOOM_STEPS.map((z): [string, string] => [
        String(z),
        `${Math.round(z * 100)}%`,
      ]),
    ],
    'fit'
  );
  zoomSelect.className = `${FIELD_CLASS} !w-24 !py-1 text-center`;

  const zoomInBtn = el('button', pagerBtnClass);
  zoomInBtn.type = 'button';
  zoomInBtn.title = ds('printPreviewZoomIn');
  zoomInBtn.append(el('i', 'ph ph-plus text-xs'));

  const zoomNav = el('div', 'flex items-center gap-1.5');
  zoomNav.append(zoomOutBtn, zoomSelect, zoomInBtn);

  const pager = el(
    'div',
    'flex flex-shrink-0 items-center justify-between gap-3 border-t border-gray-700 px-4 py-2'
  );
  pager.append(pageNav, zoomNav);
  previewCol.append(previewHeader, stage, pager);

  const body = el('div', 'flex min-h-0 flex-1 overflow-hidden');
  body.append(controlsCol, previewCol);

  // ------------------------------------------------------------------ Footer
  const status = el('span', 'flex-1 text-xs text-gray-400');
  const resetButton = el(
    'button',
    'rounded-lg border border-gray-600 px-3 py-1.5 text-xs text-gray-300 transition-colors hover:bg-gray-700 hover:text-white',
    ds('printReset')
  );
  resetButton.type = 'button';
  const systemButton = el(
    'button',
    'text-xs text-gray-400 underline underline-offset-2 transition-colors hover:text-white',
    ds('printSystem')
  );
  systemButton.type = 'button';
  const cancelButton = el(
    'button',
    'rounded-lg bg-gray-700 px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-gray-600',
    ds('cancel')
  );
  cancelButton.type = 'button';
  const printButton = el(
    'button',
    'inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50',
    ds('printDo')
  );
  printButton.type = 'button';
  printButton.disabled = printers.length === 0;

  const footer = el(
    'div',
    'flex flex-shrink-0 items-center gap-3 border-t border-gray-700 px-5 py-3'
  );
  footer.append(status, resetButton, systemButton, cancelButton, printButton);
  dialog.append(header, topBar, body, footer);

  // ------------------------------------------------------------------- State helpers
  let previewIndex = 0;
  let previewToken = 0;
  let previewZoom: 'fit' | number = 'fit';
  let lastFitRatio = 0.75;
  let busy = false;
  const pageSizes = new Map<number, { width: number; height: number }>();

  const getRangeMode = (): PrintRangeMode => {
    if (rangeCurrent.input.checked) return 'current';
    if (rangeCustom.input.checked) return 'custom';
    return 'all';
  };

  const getScaleMode = (): PrintScaleMode => {
    if (scaleNoneRadio.input.checked) return 'none';
    if (scaleShrinkRadio.input.checked) return 'shrink';
    if (scaleCustomRadio.input.checked) return 'custom';
    return 'fit';
  };

  const getDuplexMode = (): PrintDuplexMode => {
    if (!duplexEnableCtrl.input.checked) return 'simplex';
    return flipShortRadio.input.checked ? 'shortEdge' : 'longEdge';
  };

  const copies = (): number =>
    Math.min(999, Math.max(1, Math.floor(Number(copiesInput.value)) || 1));

  const customScalePct = (): number =>
    Math.min(
      400,
      Math.max(10, Math.floor(Number(customScaleInput.value)) || 100)
    );

  const pageSize = async (
    pageNumber: number
  ): Promise<{ width: number; height: number }> => {
    let size = pageSizes.get(pageNumber);
    if (!size) {
      const viewport = (await pdfDocument.getPage(pageNumber)).getViewport({
        scale: 1,
      });
      size = { width: viewport.width, height: viewport.height };
      pageSizes.set(pageNumber, size);
    }
    return size;
  };

  const selectedPages = (): number[] | null =>
    selectPrintPages({
      total,
      mode: getRangeMode(),
      currentPage: source.currentPage,
      customRange: rangeInput.value,
      subset: subsetSelect.value as PrintSubset,
      reverse: reverseCtrl.input.checked,
    });

  const syncControlStates = (): void => {
    const mode = getRangeMode();
    rangeInput.disabled = busy || mode !== 'custom';

    const duplexOn = duplexEnableCtrl.input.checked;
    flipLongRadio.input.disabled = busy || !duplexOn;
    flipShortRadio.input.disabled = busy || !duplexOn;
    duplexSub.classList.toggle('opacity-50', !duplexOn);

    customScaleInput.disabled =
      busy || handlingMode !== 'scale' || getScaleMode() !== 'custom';

    paperSelect.disabled =
      busy || (handlingMode === 'scale' && choosePaperByPdfCtrl.input.checked);
    choosePaperByPdfCtrl.input.disabled = busy || handlingMode !== 'scale';
    choosePaperByPdfCtrl.row.classList.toggle(
      'opacity-50',
      handlingMode !== 'scale'
    );

    propertiesButton.disabled = busy || printers.length === 0;

    panelScale.classList.toggle('hidden', handlingMode !== 'scale');
    panelMultiple.classList.toggle('hidden', handlingMode !== 'multiple');
    panelBooklet.classList.toggle('hidden', handlingMode !== 'booklet');

    for (const btn of [btnScale, btnMultiple, btnBooklet]) {
      const active = btn.dataset.mode === handlingMode;
      btn.className = active
        ? 'whitespace-nowrap rounded-md border border-indigo-500 bg-indigo-600 px-2 py-1.5 text-[11px] font-medium text-white transition-colors'
        : 'whitespace-nowrap rounded-md border border-gray-600 bg-gray-800 px-2 py-1.5 text-[11px] font-medium text-gray-300 transition-colors hover:bg-gray-700';
    }
  };

  const syncHandlingMode = (next: PrintHandlingMode): void => {
    handlingMode = next;
    previewIndex = 0;
    syncControlStates();
    void updatePreview();
  };

  const stepPreviewZoom = (dir: -1 | 1): void => {
    const current =
      previewZoom === 'fit' ? lastFitRatio : previewZoom;
    if (dir > 0) {
      const next = ZOOM_STEPS.find((z) => z > current + 0.01);
      previewZoom = next ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
    } else {
      const reversed = [...ZOOM_STEPS].reverse();
      const next = reversed.find((z) => z < current - 0.01);
      previewZoom = next ?? 'fit';
    }
    zoomSelect.value = previewZoom === 'fit' ? 'fit' : String(previewZoom);
    void updatePreview();
  };

  const buildCompositeSheetCanvas = async (
    targetDoc: Document,
    sheetW: number,
    sheetH: number,
    baseScale: number,
    items: Array<{
      pageNum: number | null;
      bx: number;
      byTop: number;
      w: number;
      h: number;
      quarterTurn: boolean;
      border?: boolean;
    }>,
    centerLine = false,
    token?: number
  ): Promise<HTMLCanvasElement | null> => {
    const canvas = targetDoc.createElement('canvas');
    const maxSideScale =
      Math.max(sheetW * baseScale, sheetH * baseScale) > MAX_CANVAS_SIDE
        ? MAX_CANVAS_SIDE / Math.max(sheetW, sheetH)
        : baseScale;
    canvas.width = Math.max(1, Math.ceil(sheetW * maxSideScale));
    canvas.height = Math.max(1, Math.ceil(sheetH * maxSideScale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    for (const item of items) {
      if (token !== undefined && token !== previewToken) return null;
      if (!item.pageNum) continue;
      const pdfPage = await pdfDocument.getPage(item.pageNum);
      if (token !== undefined && token !== previewToken) return null;
      const rawViewport = pdfPage.getViewport({
        scale: 1,
        rotation: (pdfPage.rotate + (item.quarterTurn ? 90 : 0)) % 360,
      });
      const renderScale = Math.max(
        0.1,
        (item.w * maxSideScale) / Math.max(1, rawViewport.width)
      );
      const rendered = await renderPage(
        source.fontDocument,
        pdfPage,
        renderScale,
        item.quarterTurn,
        printWhatSelect.value !== 'documentOnly'
      );
      if (token !== undefined && token !== previewToken) return null;
      ctx.drawImage(
        rendered,
        item.bx * maxSideScale,
        item.byTop * maxSideScale,
        item.w * maxSideScale,
        item.h * maxSideScale
      );
      if (item.border) {
        ctx.strokeStyle = '#555555';
        ctx.lineWidth = Math.max(1, maxSideScale * 0.75);
        ctx.strokeRect(
          item.bx * maxSideScale,
          item.byTop * maxSideScale,
          item.w * maxSideScale,
          item.h * maxSideScale
        );
      }
    }

    if (centerLine) {
      ctx.save();
      ctx.strokeStyle = 'rgba(100,116,139,0.45)';
      ctx.setLineDash([6 * maxSideScale, 4 * maxSideScale]);
      ctx.lineWidth = Math.max(1, maxSideScale);
      const cx = (sheetW / 2) * maxSideScale;
      ctx.beginPath();
      ctx.moveTo(cx, 6 * maxSideScale);
      ctx.lineTo(cx, (sheetH - 6) * maxSideScale);
      ctx.stroke();
      ctx.restore();
    }
    return canvas;
  };

  async function updatePreview(): Promise<void> {
    const token = ++previewToken;
    syncControlStates();
    const pages = selectedPages();
    const valid = Boolean(pages && pages.length > 0);
    rangeError.classList.toggle(
      'hidden',
      valid || getRangeMode() !== 'custom' || rangeInput.value.trim() === ''
    );
    printButton.disabled = busy || !valid || printers.length === 0;

    if (!pages || pages.length === 0) {
      paper.replaceChildren();
      pagerLabel.textContent = '';
      previewMetaEl.textContent = '';
      prevButton.disabled = nextButton.disabled = true;
      return;
    }

    const firstSize = await pageSize(pages[0]);
    if (token !== previewToken) return;

    const orientation = orientationSelect.value as PrintOrientation;
    const paperSize = paperSelect.value as PrintPaperSize;
    const autoRotate = autoRotateCtrl.input.checked;
    const autoCenter = autoCenterCtrl.input.checked;
    const chooseByPdf = choosePaperByPdfCtrl.input.checked;

    let sheetCount = pages.length;
    let gridSpec: ReturnType<typeof computeNupGrid> | null = null;
    let spreads: ReturnType<typeof computeBookletSpreads> | null = null;

    const [defaultW, defaultH] = resolveSheetSize(
      paperSize,
      orientation,
      firstSize,
      handlingMode,
      false
    );

    if (handlingMode === 'multiple') {
      gridSpec = computeNupGrid(
        pages,
        Number(pagesPerSheetSelect.value),
        pageOrderSelect.value as PrintPageOrder,
        defaultW > defaultH
      );
      sheetCount = gridSpec.sheets;
    } else if (handlingMode === 'booklet') {
      spreads = computeBookletSpreads(
        pages,
        bookletSubsetSelect.value as PrintBookletSubset
      );
      sheetCount = Math.max(1, spreads.length);
    }

    previewIndex = Math.min(Math.max(previewIndex, 0), sheetCount - 1);
    pagerLabel.textContent = ds('printSheet', {
      n: previewIndex + 1,
      m: sheetCount,
    });
    prevButton.disabled = previewIndex === 0;
    nextButton.disabled = previewIndex === sheetCount - 1;

    let sheetW = defaultW;
    let sheetH = defaultH;
    let zoomPct = 100;
    let refDocSize = firstSize;
    const placements: Array<{
      pageNum: number | null;
      bx: number;
      byTop: number;
      w: number;
      h: number;
      quarterTurn: boolean;
      border?: boolean;
    }> = [];

    if (handlingMode === 'multiple' && gridSpec) {
      const cells = gridSpec.assignments[previewIndex] ?? [];
      const margin = PRINTER_MARGIN_PT;
      const gap = 8;
      const usableW = Math.max(
        36,
        sheetW - margin * 2 - gap * (gridSpec.cols - 1)
      );
      const usableH = Math.max(
        36,
        sheetH - margin * 2 - gap * (gridSpec.rows - 1)
      );
      const cellW = usableW / gridSpec.cols;
      const cellH = usableH / gridSpec.rows;
      for (let idx = 0; idx < cells.length; idx++) {
        const pNum = cells[idx];
        if (!pNum) continue;
        const sz = await pageSize(pNum);
        const qt =
          autoRotate &&
          sz.width !== sz.height &&
          sz.width > sz.height !== cellW > cellH;
        const visW = qt ? sz.height : sz.width;
        const visH = qt ? sz.width : sz.height;
        const sc = Math.min(cellW / visW, cellH / visH);
        if (idx === 0) {
          zoomPct = sc * 100;
          refDocSize = sz;
        }
        const drawnW = visW * sc;
        const drawnH = visH * sc;
        const col = idx % gridSpec.cols;
        const row = Math.floor(idx / gridSpec.cols);
        const bx = margin + col * (cellW + gap) + (cellW - drawnW) / 2;
        const byTop = margin + row * (cellH + gap) + (cellH - drawnH) / 2;
        placements.push({
          pageNum: pNum,
          bx,
          byTop,
          w: drawnW,
          h: drawnH,
          quarterTurn: qt,
          border: borderCtrl.input.checked,
        });
      }
    } else if (handlingMode === 'booklet' && spreads) {
      const spread = spreads[previewIndex];
      const margin = PRINTER_MARGIN_PT;
      const gap = 8;
      const halfW = Math.max(36, (sheetW - margin * 2 - gap) / 2);
      const halfH = Math.max(36, sheetH - margin * 2);
      for (const half of [
        { pNum: spread.leftPage, xStart: margin },
        { pNum: spread.rightPage, xStart: margin + halfW + gap },
      ]) {
        if (!half.pNum) continue;
        const sz = await pageSize(half.pNum);
        const qt =
          autoRotate &&
          sz.width !== sz.height &&
          sz.width > sz.height !== halfW > halfH;
        const visW = qt ? sz.height : sz.width;
        const visH = qt ? sz.width : sz.height;
        const sc = Math.min(halfW / visW, halfH / visH);
        zoomPct = sc * 100;
        refDocSize = sz;
        const drawnW = visW * sc;
        const drawnH = visH * sc;
        placements.push({
          pageNum: half.pNum,
          bx: half.xStart + (halfW - drawnW) / 2,
          byTop: margin + (halfH - drawnH) / 2,
          w: drawnW,
          h: drawnH,
          quarterTurn: qt,
        });
      }
    } else {
      const pNum = pages[previewIndex];
      const sz = await pageSize(pNum);
      refDocSize = sz;
      [sheetW, sheetH] = resolveSheetSize(
        paperSize,
        orientation,
        sz,
        'scale',
        chooseByPdf
      );
      const placement = computeScalePlacement({
        docWidth: sz.width,
        docHeight: sz.height,
        sheetWidth: sheetW,
        sheetHeight: sheetH,
        scaleMode: getScaleMode(),
        customScalePct: customScalePct(),
        autoRotate,
        autoCenter,
      });
      zoomPct = placement.scale * 100;
      placements.push({
        pageNum: pNum,
        bx: placement.offsetX,
        byTop: placement.offsetTopY,
        w: placement.drawnWidth,
        h: placement.drawnHeight,
        quarterTurn: placement.quarterTurn,
      });
    }

    if (token !== previewToken) return;
    previewMetaEl.textContent =
      `${ds('printZoom')}: ${zoomPct.toFixed(1)}% · ` +
      `${ds('printDocSize')}: ${ptsToMm(refDocSize.width)}×${ptsToMm(refDocSize.height)} mm · ` +
      `${ds('printPaperSizeLabel')}: ${ptsToMm(sheetW)}×${ptsToMm(sheetH)} mm`;

    // Stage has a fixed flex size with overflow-auto, so clientWidth/Height stay constant across pages.
    const stageW = stage.clientWidth > 64 ? stage.clientWidth : 440;
    const stageH = stage.clientHeight > 64 ? stage.clientHeight : 520;
    const baseFitScale = Math.max(
      0.1,
      Math.min((stageW - 36) / sheetW, (stageH - 36) / sheetH)
    );
    lastFitRatio = baseFitScale / (96 / 72);
    const displayScale =
      previewZoom === 'fit' ? baseFitScale : (96 / 72) * previewZoom;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const renderScale = Math.min(
      3.5,
      Math.max(PREVIEW_SCALE, displayScale * dpr)
    );

    const sheetCanvas = await buildCompositeSheetCanvas(
      document,
      sheetW,
      sheetH,
      renderScale,
      placements,
      handlingMode === 'booklet',
      token
    );
    if (!sheetCanvas || token !== previewToken) return;

    paper.style.width = `${sheetW * displayScale}px`;
    paper.style.height = `${sheetH * displayScale}px`;
    sheetCanvas.style.width = '100%';
    sheetCanvas.style.height = '100%';
    sheetCanvas.style.display = 'block';
    sheetCanvas.style.filter = grayscaleCtrl.input.checked ? 'grayscale(1)' : '';
    paper.replaceChildren(sheetCanvas);
  }

  function close(): void {
    previewToken++;
    window.removeEventListener('keydown', onKeydown, true);
    overlay.remove();
  }

  function setBusy(value: boolean, message = ''): void {
    busy = value;
    status.textContent = message;
    status.classList.remove('text-red-400');
    for (const control of [
      printerSelect,
      propertiesButton,
      copiesInput,
      collateCtrl.input,
      grayscaleCtrl.input,
      printAsImgCtrl.input,
      rangeCurrent.input,
      rangeAll.input,
      rangeCustom.input,
      rangeInput,
      subsetSelect,
      reverseCtrl.input,
      duplexEnableCtrl.input,
      flipLongRadio.input,
      flipShortRadio.input,
      autoRotateCtrl.input,
      autoCenterCtrl.input,
      choosePaperByPdfCtrl.input,
      btnScale,
      btnMultiple,
      btnBooklet,
      scaleNoneRadio.input,
      scaleFitRadio.input,
      scaleShrinkRadio.input,
      scaleCustomRadio.input,
      customScaleInput,
      pagesPerSheetSelect,
      pageOrderSelect,
      borderCtrl.input,
      bookletSubsetSelect,
      paperSelect,
      orientationSelect,
      printWhatSelect,
      zoomSelect,
      zoomInBtn,
      zoomOutBtn,
      resetButton,
      systemButton,
    ]) {
      control.disabled = value;
    }
    printButton.disabled = value;
    if (!value) syncControlStates();
  }

  async function pdfBytes(pages: number[]): Promise<Uint8Array | null> {
    try {
      const whole =
        (pdfDocument.annotationStorage?.size ?? 0) > 0 &&
        pdfDocument.saveDocument
          ? await pdfDocument.saveDocument()
          : pdfDocument.getData
            ? await pdfDocument.getData()
            : null;
      if (!whole) return null;
      return await buildPrintPdf(whole, {
        pages,
        paperSize: paperSelect.value as PrintPaperSize,
        choosePaperByPdf: choosePaperByPdfCtrl.input.checked,
        orientation: orientationSelect.value as PrintOrientation,
        handling: handlingMode,
        scaleMode: getScaleMode(),
        customScalePct: customScalePct(),
        autoRotate: autoRotateCtrl.input.checked,
        autoCenter: autoCenterCtrl.input.checked,
        pagesPerSheet: Number(pagesPerSheetSelect.value),
        pageOrder: pageOrderSelect.value as PrintPageOrder,
        printPageBorder: borderCtrl.input.checked,
        bookletSubset: bookletSubsetSelect.value as PrintBookletSubset,
        printWhat: printWhatSelect.value as PrintWhatMode,
      });
    } catch (e) {
      console.warn('[Desktop] Print: could not prepare the PDF itself:', e);
      return null;
    }
  }

  async function rasterDpi(pages: number[]): Promise<number> {
    let squareInches = 0;
    for (const n of pages) {
      const sz = await pageSize(n);
      squareInches += (sz.width / 72) * (sz.height / 72);
    }
    if (!(squareInches > 0)) return MIN_PRINT_DPI;
    const fits = Math.sqrt(PRINT_PIXEL_BUDGET / squareInches);
    return Math.max(MIN_PRINT_DPI, Math.min(MAX_PRINT_DPI, Math.floor(fits)));
  }

  async function print(): Promise<void> {
    const pages = selectedPages();
    if (busy || !pages || pages.length === 0 || printers.length === 0) return;

    setBusy(true);
    try {
      const firstSize = await pageSize(pages[0]);
      const paperSize = paperSelect.value as PrintPaperSize;
      const orientation = orientationSelect.value as PrintOrientation;
      const [sheetW, sheetH] = resolveSheetSize(
        paperSize,
        orientation,
        firstSize,
        handlingMode,
        choosePaperByPdfCtrl.input.checked
      );
      const landscape = sheetW > sheetH;
      const request = {
        deviceName: printerSelect.value,
        copies: copies(),
        collate: collateCtrl.input.checked,
        paperSize,
        landscape,
        duplexMode: getDuplexMode(),
        color: !grayscaleCtrl.input.checked,
        printableArea: false,
      };
      const remember = () => {
        const next: SavedSettings = {
          printer: printerSelect.value,
          collate: collateCtrl.input.checked,
          grayscale: grayscaleCtrl.input.checked,
          printAsImage: printAsImgCtrl.input.checked,
          paper: paperSize,
          choosePaperByPdf: choosePaperByPdfCtrl.input.checked,
          duplex: getDuplexMode(),
          orientation,
          autoRotate: autoRotateCtrl.input.checked,
          autoCenter: autoCenterCtrl.input.checked,
          handling: handlingMode,
          scaleMode: getScaleMode(),
          customScalePct: customScalePct(),
          pagesPerSheet: Number(pagesPerSheetSelect.value),
          pageOrder: pageOrderSelect.value as PrintPageOrder,
          printPageBorder: borderCtrl.input.checked,
          bookletSubset: bookletSubsetSelect.value as PrintBookletSubset,
          printWhat: printWhatSelect.value as PrintWhatMode,
        };
        setStoredItem(SETTINGS_KEY, JSON.stringify(next));
      };

      if (!printAsImgCtrl.input.checked) {
        const pdf = await pdfBytes(pages);
        if (pdf) {
          status.textContent = ds('printSending');
          const vector = await bridge!.print({ ...request, pdf });
          if (vector.success) {
            remember();
            close();
            return;
          }
          if (
            vector.error === 'Unknown printer' ||
            vector.error === 'Printer did not answer'
          ) {
            throw new Error(vector.error);
          }
        }
      }

      const dpi = await rasterDpi(pages);
      const dpiScale = dpi / 72;
      const autoRotate = autoRotateCtrl.input.checked;
      const autoCenter = autoCenterCtrl.input.checked;

      interface RasterSheetSpec {
        w: number;
        h: number;
        items: Array<{
          pageNum: number | null;
          bx: number;
          byTop: number;
          w: number;
          h: number;
          quarterTurn: boolean;
          border?: boolean;
        }>;
      }
      const rasterSheets: RasterSheetSpec[] = [];

      if (handlingMode === 'multiple') {
        const grid = computeNupGrid(
          pages,
          Number(pagesPerSheetSelect.value),
          pageOrderSelect.value as PrintPageOrder,
          landscape
        );
        const margin = PRINTER_MARGIN_PT;
        const gap = 8;
        const usableW = Math.max(
          36,
          sheetW - margin * 2 - gap * (grid.cols - 1)
        );
        const usableH = Math.max(
          36,
          sheetH - margin * 2 - gap * (grid.rows - 1)
        );
        const cellW = usableW / grid.cols;
        const cellH = usableH / grid.rows;
        for (const cells of grid.assignments) {
          const items: RasterSheetSpec['items'] = [];
          for (let idx = 0; idx < cells.length; idx++) {
            const pNum = cells[idx];
            if (!pNum) continue;
            const sz = await pageSize(pNum);
            const qt =
              autoRotate &&
              sz.width !== sz.height &&
              sz.width > sz.height !== cellW > cellH;
            const visW = qt ? sz.height : sz.width;
            const visH = qt ? sz.width : sz.height;
            const sc = Math.min(cellW / visW, cellH / visH);
            const drawnW = visW * sc;
            const drawnH = visH * sc;
            const col = idx % grid.cols;
            const row = Math.floor(idx / grid.cols);
            items.push({
              pageNum: pNum,
              bx: margin + col * (cellW + gap) + (cellW - drawnW) / 2,
              byTop: margin + row * (cellH + gap) + (cellH - drawnH) / 2,
              w: drawnW,
              h: drawnH,
              quarterTurn: qt,
              border: borderCtrl.input.checked,
            });
          }
          rasterSheets.push({ w: sheetW, h: sheetH, items });
        }
      } else if (handlingMode === 'booklet') {
        const spreads = computeBookletSpreads(
          pages,
          bookletSubsetSelect.value as PrintBookletSubset
        );
        const margin = PRINTER_MARGIN_PT;
        const gap = 8;
        const halfW = Math.max(36, (sheetW - margin * 2 - gap) / 2);
        const halfH = Math.max(36, sheetH - margin * 2);
        for (const spread of spreads) {
          const items: RasterSheetSpec['items'] = [];
          for (const half of [
            { pNum: spread.leftPage, xStart: margin },
            { pNum: spread.rightPage, xStart: margin + halfW + gap },
          ]) {
            if (!half.pNum) continue;
            const sz = await pageSize(half.pNum);
            const qt =
              autoRotate &&
              sz.width !== sz.height &&
              sz.width > sz.height !== halfW > halfH;
            const visW = qt ? sz.height : sz.width;
            const visH = qt ? sz.width : sz.height;
            const sc = Math.min(halfW / visW, halfH / visH);
            const drawnW = visW * sc;
            const drawnH = visH * sc;
            items.push({
              pageNum: half.pNum,
              bx: half.xStart + (halfW - drawnW) / 2,
              byTop: margin + (halfH - drawnH) / 2,
              w: drawnW,
              h: drawnH,
              quarterTurn: qt,
            });
          }
          rasterSheets.push({ w: sheetW, h: sheetH, items });
        }
      } else {
        for (const pNum of pages) {
          const sz = await pageSize(pNum);
          const [sW, sH] = resolveSheetSize(
            paperSize,
            orientation,
            sz,
            'scale',
            choosePaperByPdfCtrl.input.checked
          );
          const pl = computeScalePlacement({
            docWidth: sz.width,
            docHeight: sz.height,
            sheetWidth: sW,
            sheetHeight: sH,
            scaleMode: getScaleMode(),
            customScalePct: customScalePct(),
            autoRotate,
            autoCenter,
          });
          rasterSheets.push({
            w: sW,
            h: sH,
            items: [
              {
                pageNum: pNum,
                bx: pl.offsetX,
                byTop: pl.offsetTopY,
                w: pl.drawnWidth,
                h: pl.drawnHeight,
                quarterTurn: pl.quarterTurn,
              },
            ],
          });
        }
      }

      removePrintRoot();
      const style = el('style');
      style.id = PRINT_STYLE_ID;
      style.textContent = `
        #${PRINT_ROOT_ID} { display: none; }
        @media print {
          @page { margin: 0; }
          html, body {
            margin: 0 !important;
            padding: 0 !important;
            height: auto !important;
            background: #fff !important;
          }
          body > *:not(#${PRINT_ROOT_ID}) { display: none !important; }
          #${PRINT_ROOT_ID} { display: block; }
          .cit-print-page {
            display: flex;
            align-items: center;
            justify-content: center;
            width: 100vw;
            height: 100vh;
            overflow: hidden;
            break-after: page;
            break-inside: avoid;
          }
          .cit-print-page:last-child { break-after: auto; }
          .cit-print-page img {
            width: 100%;
            height: 100%;
            object-fit: contain;
            display: block;
          }
        }`;
      const root = el('div');
      root.id = PRINT_ROOT_ID;

      for (let i = 0; i < rasterSheets.length; i++) {
        status.textContent = ds('printPreparing', {
          n: i + 1,
          m: rasterSheets.length,
        });
        const spec = rasterSheets[i];
        const canvas = await buildCompositeSheetCanvas(
          source.fontDocument,
          spec.w,
          spec.h,
          dpiScale,
          spec.items,
          false
        );
        if (!canvas) continue;
        const image = el('img');
        image.src = await canvasToUrl(canvas);
        if (grayscaleCtrl.input.checked) {
          image.style.filter = 'grayscale(1)';
        }
        await image.decode();
        const sheet = el('div', 'cit-print-page');
        sheet.append(image);
        root.append(sheet);
      }
      document.head.append(style);
      document.body.append(root);

      status.textContent = ds('printSending');
      const result = await bridge!.print(request);
      if (!result.success) throw new Error(result.error || '');
      remember();
      close();
    } catch (e) {
      console.error('[Desktop] Print failed:', e);
      const reason = e instanceof Error && e.message ? `: ${e.message}` : '';
      setBusy(false, `${ds('printFailed')}${reason}`);
      status.classList.add('text-red-400');
      void updatePreview();
    } finally {
      removePrintRoot();
    }
  }

  function onKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape' && !busy) {
      e.preventDefault();
      close();
    } else if (e.key === 'Enter' && !printButton.disabled) {
      e.preventDefault();
      void print();
    }
  }

  // ------------------------------------------------------------------ Wiring
  const refresh = (): void => {
    void updatePreview();
  };
  const refreshFromStart = (): void => {
    previewIndex = 0;
    void updatePreview();
  };

  propertiesButton.addEventListener('click', () => {
    if (busy || !printerSelect.value) return;
    void bridge.openPrinterProperties?.(printerSelect.value);
  });

  for (const r of [rangeCurrent.input, rangeAll.input, rangeCustom.input]) {
    r.addEventListener('change', () => {
      syncControlStates();
      if (r === rangeCustom.input && r.checked) rangeInput.focus();
      refreshFromStart();
    });
  }
  rangeInput.addEventListener('input', refreshFromStart);
  subsetSelect.addEventListener('change', refreshFromStart);
  reverseCtrl.input.addEventListener('change', refreshFromStart);

  for (const c of [
    duplexEnableCtrl.input,
    flipLongRadio.input,
    flipShortRadio.input,
    autoRotateCtrl.input,
    autoCenterCtrl.input,
    choosePaperByPdfCtrl.input,
    grayscaleCtrl.input,
    printAsImgCtrl.input,
    collateCtrl.input,
    paperSelect,
    orientationSelect,
    printWhatSelect,
    pagesPerSheetSelect,
    pageOrderSelect,
    borderCtrl.input,
    bookletSubsetSelect,
  ]) {
    c.addEventListener('change', refresh);
  }
  for (const r of [
    scaleNoneRadio.input,
    scaleFitRadio.input,
    scaleShrinkRadio.input,
    scaleCustomRadio.input,
  ]) {
    r.addEventListener('change', () => {
      syncControlStates();
      if (r === scaleCustomRadio.input && r.checked) customScaleInput.focus();
      refresh();
    });
  }
  customScaleInput.addEventListener('input', refresh);

  btnScale.addEventListener('click', () => syncHandlingMode('scale'));
  btnMultiple.addEventListener('click', () => syncHandlingMode('multiple'));
  btnBooklet.addEventListener('click', () => syncHandlingMode('booklet'));

  zoomSelect.addEventListener('change', () => {
    previewZoom =
      zoomSelect.value === 'fit' ? 'fit' : Number(zoomSelect.value) || 1;
    refresh();
  });
  zoomOutBtn.addEventListener('click', () => stepPreviewZoom(-1));
  zoomInBtn.addEventListener('click', () => stepPreviewZoom(1));
  stage.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      stepPreviewZoom(e.deltaY < 0 ? 1 : -1);
    },
    { passive: false }
  );

  resetButton.addEventListener('click', () => {
    if (busy) return;
    copiesInput.value = '1';
    collateCtrl.input.checked = true;
    grayscaleCtrl.input.checked = false;
    printAsImgCtrl.input.checked = false;
    rangeAll.input.checked = true;
    rangeInput.value = '';
    subsetSelect.value = 'all';
    reverseCtrl.input.checked = false;
    duplexEnableCtrl.input.checked = false;
    flipLongRadio.input.checked = true;
    autoRotateCtrl.input.checked = true;
    autoCenterCtrl.input.checked = true;
    choosePaperByPdfCtrl.input.checked = false;
    scaleFitRadio.input.checked = true;
    customScaleInput.value = '100';
    pagesPerSheetSelect.value = '4';
    pageOrderSelect.value = 'horizontal';
    borderCtrl.input.checked = true;
    bookletSubsetSelect.value = 'both';
    paperSelect.value = 'A4';
    orientationSelect.value = 'auto';
    printWhatSelect.value = 'documentAndAnnots';
    previewZoom = 'fit';
    zoomSelect.value = 'fit';
    syncHandlingMode('scale');
  });

  prevButton.addEventListener('click', () => {
    previewIndex--;
    refresh();
  });
  nextButton.addEventListener('click', () => {
    previewIndex++;
    refresh();
  });
  closeButton.addEventListener('click', () => !busy && close());
  cancelButton.addEventListener('click', () => !busy && close());
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay && !busy) close();
  });
  printButton.addEventListener('click', () => void print());
  systemButton.addEventListener('click', () => {
    close();
    source.systemPrint();
  });
  window.addEventListener('keydown', onKeydown, true);

  document.body.append(overlay);
  syncControlStates();
  await updatePreview();
}
