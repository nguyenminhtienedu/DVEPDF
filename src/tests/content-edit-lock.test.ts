import { describe, expect, it, vi } from 'vitest';

vi.mock('heic2any', () => ({ default: vi.fn() }));

import {
  getEditorDisabledCategories,
  isToolDisabled,
} from '../js/utils/disabled-tools';
import { getNodesByCategory } from '../js/workflow/nodes/registry';

describe('content editing lock', () => {
  it('locks original content editing tools while keeping PDF toolkit active', () => {
    expect(isToolDisabled('edit-pdf')).toBe(true);
    expect(isToolDisabled('edit-pdf-text')).toBe(true);
    expect(isToolDisabled('digital-sign-pdf')).toBe(true);
    expect(isToolDisabled('sign-pdf')).toBe(false);
    expect(isToolDisabled('view-pdf')).toBe(false);
    expect(isToolDisabled('merge-pdf')).toBe(false);
    expect(isToolDisabled('split-pdf')).toBe(false);
    expect(isToolDisabled('compress-pdf')).toBe(false);
    expect(isToolDisabled('ocr-pdf')).toBe(false);
    expect(isToolDisabled('pdf-to-word')).toBe(false);
  });

  it('disables redaction inside the embedded editor by default', () => {
    expect(getEditorDisabledCategories()).toContain('redaction');
  });

  it('hides RedactNode from workflow node categories', () => {
    const categories = getNodesByCategory();
    const allLabels = Object.values(categories)
      .flat()
      .map((entry) => entry.label);
    expect(allLabels).not.toContain('Redact');
  });
});
