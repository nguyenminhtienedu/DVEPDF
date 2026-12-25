/**
 * Differential (delta) updater for Windows NSIS installers using
 * electron-builder's `.blockmap` v2 files and HTTP Range (206) requests.
 *
 * Reconstructs the new installer by copying unchanged blocks (~80–85% of the
 * installer, mostly Electron/Chromium runtime) from the locally cached
 * previous installer and downloading only the changed byte ranges. The final
 * reconstructed file is always verified against the release's full SHA-256
 * checksum before execution.
 *
 * Kept free of Electron imports so it can be unit-tested in Node/Vitest.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';

export interface BlockmapFile {
  name: string;
  offset: number;
  checksums: string[];
  sizes: number[];
  totalSize: number;
}

export type DeltaOp =
  | { kind: 'copy'; oldStart: number; newStart: number; size: number }
  | { kind: 'download'; newStart: number; size: number };

export interface DeltaPlan {
  ops: DeltaOp[];
  totalSize: number;
  copyBytes: number;
  downloadBytes: number;
  httpRequests: number;
}

export interface RangeResponse {
  status: number;
  body: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> | Uint8Array;
}

export interface ApplyDeltaOptions {
  oldFilePath: string;
  destFilePath: string;
  plan: DeltaPlan;
  fetchRange: (start: number, endInclusive: number) => Promise<RangeResponse>;
  onProgress?: (received: number, total: number) => void;
}

const DEFAULT_MAX_GAP_BYTES = 64 * 1024;
const COPY_BUFFER_SIZE = 1024 * 1024;

/** Parses a gzipped electron-builder `.blockmap` v2 payload. */
export function parseBlockmap(gzipped: Buffer | Uint8Array): BlockmapFile {
  const raw = zlib.gunzipSync(Buffer.from(gzipped)).toString('utf8');
  const parsed = JSON.parse(raw) as {
    version?: unknown;
    files?: Array<{
      name?: unknown;
      offset?: unknown;
      checksums?: unknown;
      sizes?: unknown;
    }>;
  };
  const file = Array.isArray(parsed.files) ? parsed.files[0] : null;
  if (
    !file ||
    !Array.isArray(file.checksums) ||
    !Array.isArray(file.sizes) ||
    file.checksums.length === 0 ||
    file.checksums.length !== file.sizes.length
  ) {
    throw new Error('Invalid blockmap format');
  }
  const checksums = file.checksums.map(String);
  const sizes = file.sizes.map(Number);
  let totalSize = 0;
  for (const s of sizes) {
    if (!Number.isFinite(s) || s <= 0) {
      throw new Error('Invalid blockmap chunk size');
    }
    totalSize += s;
  }
  const offset = typeof file.offset === 'number' && file.offset >= 0 ? file.offset : 0;
  return {
    name: typeof file.name === 'string' ? file.name : 'file',
    offset,
    checksums,
    sizes,
    totalSize: offset + totalSize,
  };
}

/**
 * Computes an ordered copy/download plan from `oldMap` to `newMap`.
 * Adjacent copy/download blocks are coalesced, and tiny unchanged gaps
 * (`<= maxGapBytes`) sandwiched between two download ranges are bridged into
 * a single contiguous HTTP Range request to cut network round-trips dramatically.
 */
export function planDeltaUpdate(
  oldMap: BlockmapFile,
  newMap: BlockmapFile,
  maxGapBytes = DEFAULT_MAX_GAP_BYTES
): DeltaPlan {
  const oldIndex = new Map<string, { start: number; size: number }>();
  let oldOffset = oldMap.offset;
  for (let i = 0; i < oldMap.checksums.length; i++) {
    const size = oldMap.sizes[i];
    const hash = oldMap.checksums[i];
    if (!oldIndex.has(hash)) {
      oldIndex.set(hash, { start: oldOffset, size });
    }
    oldOffset += size;
  }

  const rawOps: DeltaOp[] = [];
  if (newMap.offset > 0) {
    rawOps.push({ kind: 'download', newStart: 0, size: newMap.offset });
  }

  let newOffset = newMap.offset;
  for (let i = 0; i < newMap.checksums.length; i++) {
    const size = newMap.sizes[i];
    const hit = oldIndex.get(newMap.checksums[i]);
    if (hit && hit.size === size) {
      rawOps.push({
        kind: 'copy',
        oldStart: hit.start,
        newStart: newOffset,
        size,
      });
    } else {
      rawOps.push({ kind: 'download', newStart: newOffset, size });
    }
    newOffset += size;
  }

  // Pass 1: coalesce contiguous operations of the same kind
  const coalesced: DeltaOp[] = [];
  for (const op of rawOps) {
    const prev = coalesced[coalesced.length - 1];
    if (
      prev &&
      prev.kind === 'copy' &&
      op.kind === 'copy' &&
      prev.oldStart + prev.size === op.oldStart &&
      prev.newStart + prev.size === op.newStart
    ) {
      prev.size += op.size;
    } else if (
      prev &&
      prev.kind === 'download' &&
      op.kind === 'download' &&
      prev.newStart + prev.size === op.newStart
    ) {
      prev.size += op.size;
    } else {
      coalesced.push({ ...op });
    }
  }

  // Pass 2: bridge small copy gaps between two download ranges
  const ops: DeltaOp[] = [];
  for (let i = 0; i < coalesced.length; i++) {
    const cur = coalesced[i];
    const prev = ops[ops.length - 1];
    const next = coalesced[i + 1];
    if (
      maxGapBytes > 0 &&
      cur.kind === 'copy' &&
      cur.size <= maxGapBytes &&
      prev?.kind === 'download' &&
      next?.kind === 'download'
    ) {
      prev.size += cur.size + next.size;
      i++;
    } else if (
      cur.kind === 'download' &&
      prev?.kind === 'download' &&
      prev.newStart + prev.size === cur.newStart
    ) {
      prev.size += cur.size;
    } else {
      ops.push({ ...cur });
    }
  }

  let copyBytes = 0;
  let downloadBytes = 0;
  let httpRequests = 0;
  for (const op of ops) {
    if (op.kind === 'copy') {
      copyBytes += op.size;
    } else {
      downloadBytes += op.size;
      httpRequests++;
    }
  }

  return {
    ops,
    totalSize: newMap.totalSize,
    copyBytes,
    downloadBytes,
    httpRequests,
  };
}

async function writeBuf(out: fs.WriteStream, buf: Buffer): Promise<void> {
  if (!out.write(buf)) {
    await new Promise<void>((resolve, reject) => {
      const onDrain = () => {
        out.off('error', onError);
        resolve();
      };
      const onError = (err: Error) => {
        out.off('drain', onDrain);
        reject(err);
      };
      out.once('drain', onDrain);
      out.once('error', onError);
    });
  }
}

async function* iterateBody(
  body: RangeResponse['body']
): AsyncGenerator<Uint8Array> {
  if (body instanceof Uint8Array) {
    yield body;
    return;
  }
  if (typeof (body as ReadableStream<Uint8Array>).getReader === 'function') {
    const reader = (body as ReadableStream<Uint8Array>).getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) yield value;
      }
    } finally {
      reader.releaseLock();
    }
    return;
  }
  for await (const chunk of body as AsyncIterable<Uint8Array>) {
    yield chunk;
  }
}

/**
 * Reconstructs `destFilePath` by executing `plan` against `oldFilePath` and
 * remote HTTP Range requests, streaming the full SHA-256 hash as bytes are
 * written.
 */
export async function applyDeltaPlan(
  options: ApplyDeltaOptions
): Promise<{ sha256: string; downloadedBytes: number }> {
  const { oldFilePath, destFilePath, plan, fetchRange, onProgress } = options;
  const hash = crypto.createHash('sha256');
  const oldFd = await fs.promises.open(oldFilePath, 'r');
  const out = fs.createWriteStream(destFilePath);
  const copyBuf = Buffer.allocUnsafe(COPY_BUFFER_SIZE);

  let downloadedBytes = 0;
  let writtenBytes = 0;

  try {
    for (const op of plan.ops) {
      if (op.kind === 'copy') {
        let remaining = op.size;
        let pos = op.oldStart;
        while (remaining > 0) {
          const toRead = Math.min(remaining, copyBuf.length);
          const { bytesRead } = await oldFd.read(copyBuf, 0, toRead, pos);
          if (bytesRead !== toRead) {
            throw new Error(
              `Unexpected EOF reading cached installer at offset ${pos}`
            );
          }
          const slice = Buffer.from(copyBuf.subarray(0, bytesRead));
          hash.update(slice);
          await writeBuf(out, slice);
          pos += bytesRead;
          remaining -= bytesRead;
          writtenBytes += bytesRead;
        }
      } else {
        const start = op.newStart;
        const end = op.newStart + op.size - 1;
        const res = await fetchRange(start, end);
        if (res.status !== 206) {
          throw new Error(
            `Expected HTTP 206 Partial Content for range ${start}-${end}, got ${res.status}`
          );
        }
        let rangeReceived = 0;
        for await (const chunk of iterateBody(res.body)) {
          const buf = Buffer.from(chunk);
          hash.update(buf);
          await writeBuf(out, buf);
          rangeReceived += buf.length;
          downloadedBytes += buf.length;
          writtenBytes += buf.length;
          onProgress?.(downloadedBytes, plan.downloadBytes);
        }
        if (rangeReceived !== op.size) {
          throw new Error(
            `Range ${start}-${end} length mismatch: expected ${op.size}, got ${rangeReceived}`
          );
        }
      }
    }
  } finally {
    await oldFd.close();
    await new Promise<void>((resolve, reject) => {
      out.once('error', reject);
      out.end(() => resolve());
    });
  }

  if (writtenBytes !== plan.totalSize) {
    throw new Error(
      `Reconstructed installer size mismatch: expected ${plan.totalSize}, got ${writtenBytes}`
    );
  }

  return { sha256: hash.digest('hex'), downloadedBytes };
}
