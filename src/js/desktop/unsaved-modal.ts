/**
 * Unified unsaved-changes confirmation modal matching DVE-PDF's light/dark
 * design system (replacing browser/OS native dialogs).
 */
export interface UnsavedModalOptions {
  title: string;
  message: string;
  detail?: string;
  stayLabel: string;
  discardLabel: string;
}

const MODAL_ID = 'dve-unsaved-modal';

export function showUnsavedModal(
  options: UnsavedModalOptions
): Promise<boolean> {
  document.getElementById(MODAL_ID)?.remove();

  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.id = MODAL_ID;
    overlay.className = 'dve-confirm-overlay';
    overlay.dataset.noTranslate = '';

    const card = document.createElement('div');
    card.className = 'dve-confirm-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'dve-unsaved-title');

    const head = document.createElement('div');
    head.className = 'dve-confirm-head';

    const iconWrap = document.createElement('div');
    iconWrap.className = 'dve-confirm-icon';
    iconWrap.innerHTML = '<i class="ph ph-warning"></i>';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'min-w-0 flex-1';

    const title = document.createElement('h2');
    title.id = 'dve-unsaved-title';
    title.className = 'dve-confirm-title';
    title.textContent = options.title;

    const msg = document.createElement('p');
    msg.className = 'dve-confirm-msg';
    msg.textContent = options.message;

    titleWrap.append(title, msg);
    if (options.detail) {
      const detail = document.createElement('p');
      detail.className = 'dve-confirm-detail';
      detail.textContent = options.detail;
      titleWrap.append(detail);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'dve-confirm-close';
    closeBtn.setAttribute('aria-label', options.stayLabel);
    closeBtn.textContent = '×';

    head.append(iconWrap, titleWrap, closeBtn);

    const actions = document.createElement('div');
    actions.className = 'dve-confirm-actions';

    const discardBtn = document.createElement('button');
    discardBtn.type = 'button';
    discardBtn.className = 'dve-confirm-btn-discard';
    discardBtn.textContent = options.discardLabel;

    const stayBtn = document.createElement('button');
    stayBtn.type = 'button';
    stayBtn.className = 'dve-confirm-btn-stay';
    stayBtn.textContent = options.stayLabel;

    actions.append(discardBtn, stayBtn);
    card.append(head, actions);
    overlay.append(card);

    const finish = (discard: boolean) => {
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(discard);
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    };

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) finish(false);
    });
    closeBtn.addEventListener('click', () => finish(false));
    stayBtn.addEventListener('click', () => finish(false));
    discardBtn.addEventListener('click', () => finish(true));
    document.addEventListener('keydown', onKey, true);

    document.body.append(overlay);
    stayBtn.focus();
  });
}
