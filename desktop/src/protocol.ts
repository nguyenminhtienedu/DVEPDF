import fs from 'node:fs';
import path from 'node:path';
import { protocol } from 'electron';
import type { ModulesManager } from './modules-manager.js';

const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.ttc': 'font/collection',
  '.otf': 'font/otf',
  '.pdf': 'application/pdf',
};

const SYSTEM_FONT_ALLOWLIST: Record<string, string[]> = {
  'times-regular.ttf': ['times.ttf', 'Times New Roman.ttf', 'LiberationSerif-Regular.ttf'],
  'times-bold.ttf': ['timesbd.ttf', 'Times New Roman Bold.ttf', 'LiberationSerif-Bold.ttf'],
  'times-italic.ttf': ['timesi.ttf', 'Times New Roman Italic.ttf', 'LiberationSerif-Italic.ttf'],
  'times-boldItalic.ttf': ['timesbi.ttf', 'Times New Roman Bold Italic.ttf', 'LiberationSerif-BoldItalic.ttf'],
  'sans-regular.ttf': ['arial.ttf', 'Arial.ttf', 'LiberationSans-Regular.ttf'],
  'sans-bold.ttf': ['arialbd.ttf', 'Arial Bold.ttf', 'LiberationSans-Bold.ttf'],
  'sans-italic.ttf': ['ariali.ttf', 'Arial Italic.ttf', 'LiberationSans-Italic.ttf'],
  'sans-boldItalic.ttf': ['arialbi.ttf', 'Arial Bold Italic.ttf', 'LiberationSans-BoldItalic.ttf'],
  'mono-regular.ttf': ['cour.ttf', 'Courier New.ttf', 'LiberationMono-Regular.ttf'],
  'mono-bold.ttf': ['courbd.ttf', 'Courier New Bold.ttf', 'LiberationMono-Bold.ttf'],
  'mono-italic.ttf': ['couri.ttf', 'Courier New Italic.ttf', 'LiberationMono-Italic.ttf'],
  'mono-boldItalic.ttf': ['courbi.ttf', 'Courier New Bold Italic.ttf', 'LiberationMono-BoldItalic.ttf'],
  'calibri-regular.ttf': ['calibri.ttf'],
  'calibri-bold.ttf': ['calibrib.ttf'],
  'calibri-italic.ttf': ['calibrii.ttf'],
  'calibri-boldItalic.ttf': ['calibriz.ttf'],
  'cambria-regular.ttc': ['cambria.ttc', 'cambria.ttf'],
  'cambria-bold.ttf': ['cambriab.ttf'],
  'cambria-italic.ttf': ['cambriai.ttf'],
  'cambria-boldItalic.ttf': ['cambriaz.ttf'],
  'tahoma-regular.ttf': ['tahoma.ttf', 'Tahoma.ttf'],
  'tahoma-bold.ttf': ['tahomabd.ttf', 'Tahoma Bold.ttf'],
  'verdana-regular.ttf': ['verdana.ttf', 'Verdana.ttf'],
  'verdana-bold.ttf': ['verdanab.ttf', 'Verdana Bold.ttf'],
  'verdana-italic.ttf': ['verdanai.ttf', 'Verdana Italic.ttf'],
  'verdana-boldItalic.ttf': ['verdanaz.ttf', 'Verdana Bold Italic.ttf'],
  'georgia-regular.ttf': ['georgia.ttf', 'Georgia.ttf'],
  'georgia-bold.ttf': ['georgiab.ttf', 'Georgia Bold.ttf'],
  'georgia-italic.ttf': ['georgiai.ttf', 'Georgia Italic.ttf'],
  'georgia-boldItalic.ttf': ['georgiaz.ttf', 'Georgia Bold Italic.ttf'],
  'segoeui-regular.ttf': ['segoeui.ttf'],
  'segoeui-bold.ttf': ['segoeuib.ttf'],
  'segoeui-italic.ttf': ['segoeuii.ttf'],
  'segoeui-boldItalic.ttf': ['segoeuiz.ttf'],
  'consola-regular.ttf': ['consola.ttf'],
  'consola-bold.ttf': ['consolab.ttf'],
  'consola-italic.ttf': ['consolai.ttf'],
  'consola-boldItalic.ttf': ['consolaz.ttf'],
};

function systemFontDirs(): string[] {
  if (process.platform === 'win32') {
    return [
      path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts'),
      ...(process.env.LOCALAPPDATA
        ? [path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Windows', 'Fonts')]
        : []),
    ];
  }
  if (process.platform === 'darwin') {
    return [
      '/System/Library/Fonts/Supplemental',
      '/Library/Fonts',
      '/System/Library/Fonts',
    ];
  }
  return [
    '/usr/share/fonts/truetype/liberation',
    '/usr/share/fonts/truetype/msttcorefonts',
    '/usr/share/fonts/truetype',
    '/usr/share/fonts',
  ];
}

function resolveSystemFont(pathname: string): string | null {
  if (!pathname.startsWith('/__system-fonts/')) return null;
  const key = path.posix.basename(pathname);
  const candidates = SYSTEM_FONT_ALLOWLIST[key];
  if (!candidates) return null;
  for (const fontDir of systemFontDirs()) {
    for (const name of candidates) {
      const candidate = path.join(fontDir, name);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    }
  }
  return null;
}

export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'app',
      privileges: {
        standard: true,
        secure: true,
        allowServiceWorkers: false,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
        codeCache: true,
      },
    },
  ]);
}

export function setupAppProtocol(
  distDir: string,
  modulesManager: ModulesManager
): void {
  protocol.handle('app', async (request) => {
    try {
      const parsedUrl = new URL(request.url);
      let pathname = decodeURIComponent(parsedUrl.pathname);

      // Normalize root
      if (pathname === '' || pathname === '/') {
        pathname = '/index.html';
      }

      // 1. Check allowlisted system fonts (e.g. Times New Roman for Vietnamese comments)
      const systemFontFile = resolveSystemFont(pathname);
      if (systemFontFile) {
        return serveFile(systemFontFile);
      }

      // 2. Check if it's a module mount (e.g. /modules/pymupdf/... or /libreoffice-wasm/...)
      const mountedFile = modulesManager.resolveMountedFile(pathname);
      if (mountedFile) {
        return serveFile(mountedFile);
      }

      // 2. Check dist directory
      const directPath = path.join(distDir, pathname);
      if (fs.existsSync(directPath) && fs.statSync(directPath).isFile()) {
        return serveFile(directPath);
      }

      // 3. Try clean URLs: /merge-pdf -> /merge-pdf.html
      const htmlCandidate = path.join(distDir, `${pathname}.html`);
      if (fs.existsSync(htmlCandidate) && fs.statSync(htmlCandidate).isFile()) {
        return serveFile(htmlCandidate);
      }

      // 4. Try i18n clean URLs: /vi/merge-pdf -> try /vi/merge-pdf.html, then fallback to /merge-pdf.html
      const langMatch = pathname.match(
        /^\/([a-z]{2}(?:-[A-Za-z]+)?)\/([a-z0-9-]+(?:\.html)?)$/
      );
      if (langMatch) {
        const [, lang, tool] = langMatch;
        const toolName = tool.endsWith('.html') ? tool : `${tool}.html`;
        const langPath = path.join(distDir, lang, toolName);
        if (fs.existsSync(langPath) && fs.statSync(langPath).isFile()) {
          return serveFile(langPath);
        }
        const fallbackPath = path.join(distDir, toolName);
        if (fs.existsSync(fallbackPath) && fs.statSync(fallbackPath).isFile()) {
          return serveFile(fallbackPath);
        }
      }

      // 5. Try language root: /vi/ -> /dist/vi/index.html or /dist/index.html
      const langRootMatch = pathname.match(/^\/([a-z]{2}(?:-[A-Za-z]+)?)\/?$/);
      if (langRootMatch) {
        const lang = langRootMatch[1];
        const langIndexPath = path.join(distDir, lang, 'index.html');
        if (
          fs.existsSync(langIndexPath) &&
          fs.statSync(langIndexPath).isFile()
        ) {
          return serveFile(langIndexPath);
        }
        const rootIndexPath = path.join(distDir, 'index.html');
        if (
          fs.existsSync(rootIndexPath) &&
          fs.statSync(rootIndexPath).isFile()
        ) {
          return serveFile(rootIndexPath);
        }
      }

      return new Response('Not Found', { status: 404 });
    } catch (err: unknown) {
      console.error('[Protocol] Error serving request:', err);
      return new Response('Internal Server Error', { status: 500 });
    }
  });
}

function serveFile(filePath: string): Response {
  const data = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();

  const headers = new Headers();
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
  headers.set('Access-Control-Allow-Origin', '*');

  // Specific handling for LibreOffice gz files
  if (filePath.endsWith('.wasm.gz')) {
    headers.set('Content-Type', 'application/wasm');
    headers.set('Content-Encoding', 'gzip');
    headers.set('Vary', 'Accept-Encoding');
  } else if (filePath.endsWith('.data.gz')) {
    headers.set('Content-Type', 'application/octet-stream');
    headers.set('Content-Encoding', 'gzip');
    headers.set('Vary', 'Accept-Encoding');
  } else {
    headers.set('Content-Type', MIME_MAP[ext] || 'application/octet-stream');
  }

  return new Response(data, {
    status: 200,
    headers,
  });
}
