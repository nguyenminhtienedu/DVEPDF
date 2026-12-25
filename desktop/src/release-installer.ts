/**
 * Picks the Windows installer out of a GitHub release, for "Update and
 * restart". Kept free of Electron imports so it can be unit-tested.
 */

export interface ReleaseInstaller {
  name: string;
  url: string;
  size: number;
  /** Lowercase hex. */
  sha256: string;
  /** Optional `.blockmap` asset URL for differential (delta) updates. */
  blockmapUrl?: string;
  /** Version extracted from the installer filename (e.g. "1.0.6"). */
  version?: string;
}

interface ReleaseAsset {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
  /** "sha256:<hex>", given by GitHub for newer uploads. */
  digest?: unknown;
}

/** The installer's name for each Windows build: x64, and x86 for ia32. */
const INSTALLER_NAME: Record<string, RegExp> = {
  x64: /^DVE-PDF-[\w.-]+-Windows-x64-Setup\.exe$/,
  ia32: /^DVE-PDF-[\w.-]+-Windows-x86-Setup\.exe$/,
};
const HEX_64 = /^[0-9a-f]{64}$/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The release's Setup.exe and its SHA-256: from the asset's digest, else
 * from the release notes ("`<name>`: `<hex>`", as each release lists them).
 * `arch` is the running app's (process.arch): a 32-bit app takes the x86
 * installer, never the x64 one, which would not run there.
 * Null when there is no installer for it from our releases or no hash to
 * check it with: the app then sends the user to the download page instead.
 */
export function findInstaller(
  release: { assets?: unknown; body?: unknown },
  downloadPrefix: string,
  arch = 'x64'
): ReleaseInstaller | null {
  const pattern = INSTALLER_NAME[arch];
  if (!pattern) return null;
  const assets = Array.isArray(release.assets)
    ? (release.assets as ReleaseAsset[])
    : [];
  const asset = assets.find(
    (a) => typeof a.name === 'string' && pattern.test(a.name)
  );
  if (!asset) return null;
  const name = asset.name as string;
  const url = asset.browser_download_url;
  if (typeof url !== 'string' || !url.startsWith(downloadPrefix)) return null;

  let sha256 = '';
  if (typeof asset.digest === 'string' && asset.digest.startsWith('sha256:')) {
    sha256 = asset.digest.slice('sha256:'.length).toLowerCase();
  } else if (typeof release.body === 'string') {
    const match = new RegExp(
      `${escapeRegExp(name)}\`?\\s*[:：]\\s*\`?([0-9a-fA-F]{64})`
    ).exec(release.body);
    if (match) sha256 = match[1].toLowerCase();
  }
  if (!HEX_64.test(sha256)) return null;

  const blockmapAsset = assets.find(
    (a) =>
      a.name === `${name}.blockmap` &&
      typeof a.browser_download_url === 'string' &&
      a.browser_download_url.startsWith(downloadPrefix)
  );
  const versionMatch = /^DVE-PDF-([\w.-]+)-Windows-(?:x64|x86)-Setup\.exe$/.exec(
    name
  );

  return {
    name,
    url,
    size: typeof asset.size === 'number' ? asset.size : 0,
    sha256,
    blockmapUrl: blockmapAsset?.browser_download_url as string | undefined,
    version: versionMatch?.[1],
  };
}

const SHA_SECTION = /^(?:\*\*SHA-256\*\*|#{1,3}\s*SHA-256\b)/im;
const LEADING_TITLE = /^#{1,3}\s+DVE-PDF\b[^\n]*\n*/i;
const MAX_NOTES_LENGTH = 1500;

/**
 * Extracts readable changelog text from GitHub release notes, stripping the
 * trailing SHA-256 checksum block and redundant title line.
 */
export function extractReleaseNotes(body: unknown): string {
  if (typeof body !== 'string') return '';
  let text = body.replace(/\r\n/g, '\n');
  const shaMatch = SHA_SECTION.exec(text);
  if (shaMatch) {
    text = text.slice(0, shaMatch.index);
  }
  text = text.replace(LEADING_TITLE, '').trim();
  if (text.length > MAX_NOTES_LENGTH) {
    text = `${text.slice(0, MAX_NOTES_LENGTH - 1).trimEnd()}…`;
  }
  return text;
}
