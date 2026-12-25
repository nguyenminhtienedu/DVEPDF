import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { describe, it, expect } from 'vitest';
import {
  applyDeltaPlan,
  parseBlockmap,
  planDeltaUpdate,
} from '../../desktop/src/delta-updater';
import { findInstaller } from '../../desktop/src/release-installer';

function makeBlockmap(chunks: Buffer[]): Buffer {
  const checksums = chunks.map((c) =>
    crypto.createHash('sha512').update(c).digest('base64')
  );
  const sizes = chunks.map((c) => c.length);
  return zlib.gzipSync(
    Buffer.from(
      JSON.stringify({
        version: '2',
        files: [{ name: 'file', offset: 0, checksums, sizes }],
      })
    )
  );
}

describe('delta-updater (.blockmap differential updates)', () => {
  it('plans coalesced copy/download ops and reconstructs exact SHA-256', async () => {
    const c1 = Buffer.alloc(128 * 1024, 0x11);
    const c2 = Buffer.alloc(128 * 1024, 0x22);
    const c3Old = Buffer.alloc(64 * 1024, 0x33);
    const c3New = Buffer.alloc(64 * 1024, 0x99);
    const c4Tiny = Buffer.alloc(8 * 1024, 0x44); // <= 64 KB gap sandwiched between downloads
    const c5Old = Buffer.alloc(64 * 1024, 0x55);
    const c5New = Buffer.alloc(64 * 1024, 0xaa);
    const c6 = Buffer.alloc(256 * 1024, 0x66);

    const oldChunks = [c1, c2, c3Old, c4Tiny, c5Old, c6];
    const newChunks = [c1, c2, c3New, c4Tiny, c5New, c6];

    const oldFileBuf = Buffer.concat(oldChunks);
    const newFileBuf = Buffer.concat(newChunks);
    const expectedSha = crypto
      .createHash('sha256')
      .update(newFileBuf)
      .digest('hex');

    const oldMap = parseBlockmap(makeBlockmap(oldChunks));
    const newMap = parseBlockmap(makeBlockmap(newChunks));
    const plan = planDeltaUpdate(oldMap, newMap, 64 * 1024);

    // c1+c2 copied in 1 op, c3New+c4Tiny+c5New bridged into 1 HTTP range, c6 copied in 1 op
    expect(plan.httpRequests).toBe(1);
    expect(plan.totalSize).toBe(newFileBuf.length);
    expect(plan.downloadBytes).toBe(c3New.length + c4Tiny.length + c5New.length);
    expect(plan.copyBytes).toBe(c1.length + c2.length + c6.length);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dve-delta-test-'));
    try {
      const oldPath = path.join(tmp, 'old.exe');
      const destPath = path.join(tmp, 'new.exe');
      fs.writeFileSync(oldPath, oldFileBuf);

      const progressEvents: Array<[number, number]> = [];
      const result = await applyDeltaPlan({
        oldFilePath: oldPath,
        destFilePath: destPath,
        plan,
        fetchRange: async (start, end) => ({
          status: 206,
          body: new Uint8Array(newFileBuf.subarray(start, end + 1)),
        }),
        onProgress: (received, total) => progressEvents.push([received, total]),
      });

      expect(result.sha256).toBe(expectedSha);
      expect(result.downloadedBytes).toBe(plan.downloadBytes);
      expect(fs.readFileSync(destPath).equals(newFileBuf)).toBe(true);
      expect(progressEvents.at(-1)).toEqual([
        plan.downloadBytes,
        plan.downloadBytes,
      ]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('rejects non-206 range responses cleanly so caller can fall back to full download', async () => {
    const a = Buffer.alloc(16 * 1024, 0x01);
    const b = Buffer.alloc(16 * 1024, 0x02);
    const plan = planDeltaUpdate(
      parseBlockmap(makeBlockmap([a])),
      parseBlockmap(makeBlockmap([b]))
    );
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dve-delta-err-'));
    try {
      const oldPath = path.join(tmp, 'old.exe');
      const destPath = path.join(tmp, 'new.exe');
      fs.writeFileSync(oldPath, a);
      await expect(
        applyDeltaPlan({
          oldFilePath: oldPath,
          destFilePath: destPath,
          plan,
          fetchRange: async () => ({ status: 200, body: new Uint8Array(b) }),
        })
      ).rejects.toThrow(/206/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('extracts blockmapUrl and version in findInstaller', () => {
    const prefix = 'https://github.com/nguyenminhtienedu/DVEPDF/releases/';
    const sha = 'a'.repeat(64);
    const found = findInstaller(
      {
        assets: [
          {
            name: 'DVE-PDF-1.0.6-Windows-x64-Setup.exe',
            browser_download_url: `${prefix}download/v1.0.6/DVE-PDF-1.0.6-Windows-x64-Setup.exe`,
            size: 144_000_000,
            digest: `sha256:${sha}`,
          },
          {
            name: 'DVE-PDF-1.0.6-Windows-x64-Setup.exe.blockmap',
            browser_download_url: `${prefix}download/v1.0.6/DVE-PDF-1.0.6-Windows-x64-Setup.exe.blockmap`,
            size: 150_000,
          },
        ],
      },
      prefix,
      'x64'
    );
    expect(found).toEqual({
      name: 'DVE-PDF-1.0.6-Windows-x64-Setup.exe',
      url: `${prefix}download/v1.0.6/DVE-PDF-1.0.6-Windows-x64-Setup.exe`,
      size: 144_000_000,
      sha256: sha,
      blockmapUrl: `${prefix}download/v1.0.6/DVE-PDF-1.0.6-Windows-x64-Setup.exe.blockmap`,
      version: '1.0.6',
    });
  });
});
