import { describe, expect, it } from 'vitest';
import {
  extractReleaseNotes,
  findInstaller,
} from '../../desktop/src/release-installer';

const PREFIX =
  'https://github.com/nguyenminhtienedu/DVEPDF-releases/releases/download/';
const HASH = 'a'.repeat(64);
const setup = (extra: Record<string, unknown> = {}) => ({
  name: 'DVE-PDF-1.0.6-Windows-x64-Setup.exe',
  browser_download_url: `${PREFIX}1.0.6/DVE-PDF-1.0.6-Windows-x64-Setup.exe`,
  size: 144_000_000,
  ...extra,
});
const portable = {
  name: 'DVE-PDF-1.0.6-Windows-x64-Portable.exe',
  browser_download_url: `${PREFIX}1.0.6/DVE-PDF-1.0.6-Windows-x64-Portable.exe`,
};

describe('findInstaller', () => {
  it('takes the hash from the release notes', () => {
    const body = `**SHA-256**\n- \`DVE-PDF-1.0.6-Windows-x64-Setup.exe\`: \`${HASH.toUpperCase()}\`\n- \`DVE-PDF-1.0.6-Windows-x64-Portable.exe\`: \`${'b'.repeat(64)}\``;
    expect(
      findInstaller({ assets: [portable, setup()], body }, PREFIX)
    ).toEqual({
      name: 'DVE-PDF-1.0.6-Windows-x64-Setup.exe',
      url: `${PREFIX}1.0.6/DVE-PDF-1.0.6-Windows-x64-Setup.exe`,
      size: 144_000_000,
      sha256: HASH,
    });
  });

  it("prefers GitHub's own digest", () => {
    const found = findInstaller(
      { assets: [setup({ digest: `sha256:${'c'.repeat(64)}` })], body: '' },
      PREFIX
    );
    expect(found?.sha256).toBe('c'.repeat(64));
  });

  it('gives up without a hash to check against', () => {
    expect(findInstaller({ assets: [setup()], body: 'notes' }, PREFIX)).toBe(
      null
    );
  });

  it('gives a 32-bit app the x86 installer, never the x64 one', () => {
    const x86 = setup({
      name: 'DVE-PDF-1.0.6-Windows-x86-Setup.exe',
      browser_download_url: `${PREFIX}1.0.6/DVE-PDF-1.0.6-Windows-x86-Setup.exe`,
      digest: `sha256:${'d'.repeat(64)}`,
    });
    const x64 = setup({ digest: `sha256:${HASH}` });
    expect(findInstaller({ assets: [x64, x86] }, PREFIX, 'ia32')?.name).toBe(
      'DVE-PDF-1.0.6-Windows-x86-Setup.exe'
    );
    expect(findInstaller({ assets: [x64] }, PREFIX, 'ia32')).toBe(null);
    expect(findInstaller({ assets: [x64, x86] }, PREFIX, 'x64')?.name).toBe(
      'DVE-PDF-1.0.6-Windows-x64-Setup.exe'
    );
    expect(findInstaller({ assets: [x64] }, PREFIX, 'arm64')).toBe(null);
  });

  it('only takes installers from our releases', () => {
    const elsewhere = setup({
      browser_download_url: 'https://example.com/DVE-PDF-1.0.6-Windows-x64-Setup.exe',
      digest: `sha256:${HASH}`,
    });
    expect(findInstaller({ assets: [elsewhere] }, PREFIX)).toBe(null);
    expect(
      findInstaller({ assets: [{ ...portable, digest: `sha256:${HASH}` }] }, PREFIX)
    ).toBe(null);
  });
});

describe('extractReleaseNotes', () => {
  it('strips leading title and trailing SHA-256 block while keeping changelog notes', () => {
    const body = [
      '## DVE-PDF v1.0.2',
      '',
      '- Thêm tính năng thu phóng xem trước khi in',
      '- Sửa lỗi chọn ảnh trong Ghép PDF',
      '',
      '**SHA-256**',
      '- `DVE-PDF-1.0.2-Windows-x64-Setup.exe`: `aaaa`',
    ].join('\n');
    expect(extractReleaseNotes(body)).toBe(
      '- Thêm tính năng thu phóng xem trước khi in\n- Sửa lỗi chọn ảnh trong Ghép PDF'
    );
  });

  it('returns empty string for missing or non-string bodies', () => {
    expect(extractReleaseNotes(undefined)).toBe('');
    expect(extractReleaseNotes('**SHA-256**\n- file: abc')).toBe('');
  });
});
