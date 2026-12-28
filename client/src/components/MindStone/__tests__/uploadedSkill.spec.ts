/**
 * Reading an uploaded skill in the browser (MindStone-Agent #403): the zip reader's refusals, the
 * folder reader, the two layouts, the Console's pre-check and the base64 the gateway takes.
 */
import { constants, deflateRawSync, inflateRawSync } from 'zlib';
import { DecompressionStream, TransformStream } from 'stream/web';
import type { InflateRaw, UploadEntry } from '../uploadedSkill';
import {
  INFLATE_SLICE_BYTES,
  SKILL_UPLOAD_LIMITS,
  browserInflateRaw,
  crc32,
  precheckSkillFiles,
  readFolderEntries,
  readZipEntries,
  skillFromEntries,
  toBase64,
  uploadDraftBody,
} from '../uploadedSkill';
import { buildZip, zipBlob } from 'test/skillZip';

const MIB = 1024 * 1024;

beforeAll(() => {
  (globalThis as { DecompressionStream?: unknown }).DecompressionStream = DecompressionStream;
});

/** The browser's inflater, counted: how many inflates began, and how many bytes came out. */
function countingInflater() {
  const base = browserInflateRaw() as InflateRaw;
  const seen = { started: 0, produced: 0, cancelled: 0 };
  const inflateRaw: InflateRaw = (data) => {
    seen.started += 1;
    const stream = base(data);
    return {
      read: async () => {
        const chunk = await stream.read();
        if (!chunk.done && chunk.value) seen.produced += chunk.value.length;
        return chunk;
      },
      cancel: () => {
        seen.cancelled += 1;
        stream.cancel();
      },
    };
  };
  return { inflateRaw, seen };
}

const text = (entry: UploadEntry) => new TextDecoder().decode(entry.bytes);
const read = (bytes: Buffer, options = {}) => readZipEntries(zipBlob(bytes), options);

/**
 * A DecompressionStream that behaves as a browser's does at its most eager: each chunk written is
 * inflated in full at once and all of its output is queued before any of it is read, with no
 * backpressure on either side. It records the size of each write and the bytes it inflated.
 */
function eagerInflater() {
  const seen = { writes: [] as number[], inflated: 0 };
  class EagerDecompressionStream {
    readable: unknown;
    writable: unknown;
    constructor() {
      const received: Buffer[] = [];
      let emitted = 0;
      const inflateAll = (finish: boolean) =>
        inflateRawSync(
          Buffer.concat(received),
          finish ? {} : { finishFlush: constants.Z_SYNC_FLUSH },
        );
      const stream = new TransformStream<Uint8Array, Uint8Array>(
        {
          transform(chunk, controller) {
            seen.writes.push(chunk.length);
            received.push(Buffer.from(chunk));
            const all = inflateAll(false);
            for (let at = emitted; at < all.length; at += 64 * 1024) {
              const piece = all.subarray(at, Math.min(at + 64 * 1024, all.length));
              seen.inflated += piece.length;
              controller.enqueue(new Uint8Array(piece));
            }
            emitted = all.length;
          },
          flush() {
            // A deflate stream that doesn't end properly is refused here.
            inflateAll(true);
          },
        },
        { highWaterMark: Infinity },
        { highWaterMark: Infinity },
      );
      this.readable = stream.readable;
      this.writable = stream.writable;
    }
  }
  return { Stream: EagerDecompressionStream, seen };
}

describe("the zip reader with a browser's eager inflater", () => {
  const global = globalThis as { DecompressionStream?: unknown };
  let eager: ReturnType<typeof eagerInflater>;
  beforeEach(() => {
    eager = eagerInflater();
    global.DecompressionStream = eager.Stream;
  });
  afterEach(() => {
    global.DecompressionStream = DecompressionStream;
  });
  /** At most what one slice can inflate to: deflate expands at most about 1032 to 1. */
  const ONE_SLICE_OUT = 1032 * INFLATE_SLICE_BYTES;

  it('stops an entry that claims 10 bytes near that, not after inflating all of it', async () => {
    const result = await read(
      buildZip([{ name: 'bomb.md', data: Buffer.alloc(6 * MIB), size: 10 }]),
    );
    expect(result).toEqual({
      ok: false,
      problem: { code: 'entry_size_mismatch', path: 'bomb.md' },
    });
    expect(eager.seen.inflated).toBeLessThanOrEqual(10 + ONE_SLICE_OUT);
  });

  it('stops at the cap for all entries within one slice past it, whatever was declared', async () => {
    // One entry of 6 MiB, declared as such, against a 1 MiB cap for all entries: only the count as the
    // bytes come can stop it, and only slices keep what was inflated near the cap.
    const cap = MIB;
    const result = await read(buildZip([{ name: 'big.md', data: Buffer.alloc(6 * MIB) }]), {
      limits: {
        maxFileBytes: 64 * MIB,
        maxDeclaredBytes: Number.MAX_SAFE_INTEGER,
        maxInflatedBytes: cap,
      },
    });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.problem).toEqual({ code: 'zip_inflated_too_large' });
    expect(eager.seen.inflated).toBeLessThanOrEqual(cap + ONE_SLICE_OUT);
  });

  it('writes the deflate data in slices of at most INFLATE_SLICE_BYTES, and reads text back exactly', async () => {
    const text = Array.from(
      { length: 12_000 },
      (_, index) => `line ${index}: ${index * 7919}\n`,
    ).join('');
    expect(text.length).toBeGreaterThan(200_000);
    const result = await read(buildZip([{ name: 'notes.md', data: text }]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(new TextDecoder().decode(result.entries[0].bytes)).toBe(text);
    expect(eager.seen.writes.length).toBeGreaterThan(1);
    expect(Math.max(...eager.seen.writes)).toBeLessThanOrEqual(INFLATE_SLICE_BYTES);
  });

  it('refuses deflate data that is damaged, or cut short', async () => {
    // The first bytes of the deflate data, damaged.
    const bytes = buildZip([{ name: 'bad.md', data: 'hello hello hello' }]);
    const at = bytes.indexOf(Buffer.from('bad.md')) + 'bad.md'.length;
    bytes[at] = 0xff;
    bytes[at + 1] = 0xff;
    const refused = await read(bytes);
    expect(refused).toEqual({ ok: false, problem: { code: 'zip_corrupt', path: 'bad.md' } });
    // Cut short: the central directory says the data is shorter than the deflate stream needs.
    const short = buildZip([{ name: 'cut.md', data: 'x'.repeat(5000) + 'y'.repeat(5000) }]);
    const cd = short.readUInt32LE(short.length - 6);
    short.writeUInt32LE(short.readUInt32LE(cd + 20) - 4, cd + 20);
    const cut = await read(short);
    expect(cut.ok === false && cut.problem.code).toBe('zip_corrupt');
  });

  it('stops feeding the inflater once the reader cancels', async () => {
    const inflate = browserInflateRaw() as InflateRaw;
    const stream = inflate(new Uint8Array(deflateRawSync(Buffer.alloc(4 * MIB))));
    const first = await stream.read();
    expect(first.done).toBe(false);
    stream.cancel();
    const writesAtCancel = eager.seen.writes.length;
    expect(await stream.read()).toEqual({ done: true });
    expect(eager.seen.writes.length).toBe(writesAtCancel);
  });
});

describe('the zip reader', () => {
  it('reads stored and deflated entries, skipping folders', async () => {
    const result = await read(
      buildZip([
        { name: 'SKILL.md', data: '# Receipts', method: 0 },
        { name: 'references/', data: '' },
        { name: 'references/x.md', data: 'x'.repeat(5000) },
      ]),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.entries.map((entry) => entry.path)).toEqual(['SKILL.md', 'references/x.md']);
    expect(text(result.entries[1])).toBe('x'.repeat(5000));
    expect(result.leftOut).toEqual([]);
  });

  it('refuses an absolute entry name (Z1)', async () => {
    const result = await read(buildZip([{ name: '/etc/x', data: 'a' }]));
    expect(result).toEqual({ ok: false, problem: { code: 'entry_name_absolute', path: '/etc/x' } });
  });

  it.each(['a/../../x', '..', '../x', 'a/..'])(
    'refuses the entry name %s, which has a .. part (Z2)',
    async (name) => {
      const result = await read(buildZip([{ name, data: 'a' }]));
      expect(result).toEqual({ ok: false, problem: { code: 'entry_name_parent', path: name } });
    },
  );

  it('refuses a backslash in an entry name (Z3)', async () => {
    const result = await read(buildZip([{ name: 'a\\..\\x', data: 'a' }]));
    expect(result.ok === false && result.problem.code).toBe('entry_name_backslash');
  });

  it.each(['C:/x', 'C:x', 'z:'])('refuses the drive-letter name %s (Z4)', async (name) => {
    const result = await read(buildZip([{ name, data: 'a' }]));
    expect(result.ok === false && result.problem.code).toBe('entry_name_drive');
  });

  it('refuses a name with an empty part, a control character, or bytes that are not UTF-8', async () => {
    for (const spec of [
      { name: 'a//b', data: 'a' },
      { name: 'a/./b', data: 'a' },
      { name: 'a\u0001b', data: 'a' },
      { name: 'x', nameBytes: Buffer.from([0xff, 0xfe]), data: 'a' },
    ]) {
      const result = await read(buildZip([spec]));
      expect([spec.name, result.ok === false && result.problem.code]).toEqual([
        spec.name,
        'entry_name_invalid',
      ]);
    }
  });

  it('refuses a link stored in a zip, and a FIFO or device entry (Z5)', async () => {
    const link = await read(
      buildZip([
        {
          name: 'references/key',
          data: '../../.ssh/id_rsa',
          method: 0,
          external: (0o120777 << 16) >>> 0,
        },
      ]),
    );
    expect(link).toEqual({ ok: false, problem: { code: 'entry_link', path: 'references/key' } });
    const macLink = await read(
      buildZip([{ name: 'k', data: 'x', madeBy: 19, external: (0o120755 << 16) >>> 0 }]),
    );
    expect(macLink.ok === false && macLink.problem.code).toBe('entry_link');
    const reparse = await read(buildZip([{ name: 'k', data: 'x', madeBy: 0, external: 0x400 }]));
    expect(reparse.ok === false && reparse.problem.code).toBe('entry_link');
    const fifo = await read(buildZip([{ name: 'f', data: '', external: (0o010644 << 16) >>> 0 }]));
    expect(fifo).toEqual({ ok: false, problem: { code: 'entry_special', path: 'f' } });
    const device = await read(
      buildZip([{ name: 'd', data: '', external: (0o020644 << 16) >>> 0 }]),
    );
    expect(device.ok === false && device.problem.code).toBe('entry_special');
  });

  it('refuses declared sizes over the cap before inflating anything (Z6)', async () => {
    const { inflateRaw, seen } = countingInflater();
    // Small data that claims to be large: five entries of 1.9 MiB declared is over 8.5 MiB.
    const specs = Array.from({ length: 5 }, (_, index) => ({
      name: `f${index}.md`,
      data: 'a',
      size: Math.floor(1.9 * MIB),
    }));
    const result = await read(buildZip(specs), { inflateRaw });
    expect(result).toEqual({ ok: false, problem: { code: 'zip_total_too_large' } });
    expect(seen.started).toBe(0);
  });

  it('refuses one entry declared over 2 MiB before inflating anything', async () => {
    const { inflateRaw, seen } = countingInflater();
    const result = await read(buildZip([{ name: 'big.md', data: 'a', size: 2 * MIB + 1 }]), {
      inflateRaw,
    });
    expect(result).toEqual({ ok: false, problem: { code: 'entry_too_large', path: 'big.md' } });
    expect(seen.started).toBe(0);
  });

  it('refuses an entry count over the cap from the end record (Z7)', async () => {
    const { inflateRaw, seen } = countingInflater();
    const result = await read(buildZip([{ name: 'a', data: 'a' }], { entries: 1001 }), {
      inflateRaw,
    });
    expect(result).toEqual({ ok: false, problem: { code: 'zip_too_many_entries' } });
    expect(seen.started).toBe(0);
  });

  it('stops an entry that inflates past its declared size, near that size (Z8)', async () => {
    const { inflateRaw, seen } = countingInflater();
    // 6 MiB of zeros deflate to a few KB; the headers say 10 bytes.
    const result = await read(
      buildZip([{ name: 'bomb.md', data: Buffer.alloc(6 * MIB), size: 10 }]),
      {
        inflateRaw,
      },
    );
    expect(result).toEqual({
      ok: false,
      problem: { code: 'entry_size_mismatch', path: 'bomb.md' },
    });
    expect(seen.cancelled).toBe(1);
    // One chunk at most past the declared size, never the 6 MiB.
    expect(seen.produced).toBeLessThanOrEqual(10 + 256 * 1024);
  });

  it('refuses an entry that inflates to less than its declared size', async () => {
    const result = await read(buildZip([{ name: 'short.md', data: 'abc', size: 4 }]));
    expect(result.ok === false && result.problem.code).toBe('entry_size_mismatch');
  });

  it('stops at the running cap on bytes inflated in all, whatever was declared', async () => {
    const { inflateRaw, seen } = countingInflater();
    // Five entries of 1.9 MiB each, each its declared size: 9.5 MiB in all. With the declared-size cap
    // set out of the way, only the running count can stop them.
    const specs = Array.from({ length: 5 }, (_, index) => ({
      name: `f${index}.md`,
      data: Buffer.alloc(Math.floor(1.9 * MIB), index),
    }));
    const result = await read(buildZip(specs), {
      inflateRaw,
      limits: { maxDeclaredBytes: Number.MAX_SAFE_INTEGER },
    });
    // `ok` first: a result that holds 9.5 MiB of entries is too large for a readable diff.
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.problem).toEqual({ code: 'zip_inflated_too_large' });
    expect(seen.cancelled).toBe(1);
    expect(seen.produced).toBeGreaterThan(SKILL_UPLOAD_LIMITS.maxInflatedBytes);
    expect(seen.produced).toBeLessThanOrEqual(SKILL_UPLOAD_LIMITS.maxInflatedBytes + 256 * 1024);
  });

  it('stops stored entries at the cap for all entries too', async () => {
    const result = await read(
      buildZip([
        { name: 'a.md', data: 'a'.repeat(600), method: 0 },
        { name: 'b.md', data: 'b'.repeat(600), method: 0 },
      ]),
      { limits: { maxInflatedBytes: 1000, maxDeclaredBytes: Number.MAX_SAFE_INTEGER } },
    );
    expect(result).toEqual({ ok: false, problem: { code: 'zip_inflated_too_large' } });
  });

  it('refuses an encrypted entry, an unsupported method and a Zip64 archive (Z9)', async () => {
    const encrypted = await read(buildZip([{ name: 'e.md', data: 'a', flags: 0x801 }]));
    expect(encrypted).toEqual({ ok: false, problem: { code: 'entry_encrypted', path: 'e.md' } });
    const method = await read(buildZip([{ name: 'm.md', data: 'a', method: 12 }]));
    expect(method).toEqual({ ok: false, problem: { code: 'entry_method', path: 'm.md' } });
    const zip64 = await read(buildZip([{ name: 'a', data: 'a' }], { zip64Locator: true }));
    expect(zip64).toEqual({ ok: false, problem: { code: 'zip_unsupported' } });
    const sizes64 = await read(buildZip([{ name: 'a', data: 'a', size: 0xffffffff }]));
    expect(sizes64.ok === false && sizes64.problem.code).toBe('zip_unsupported');
    const disks = await read(buildZip([{ name: 'a', data: 'a' }], { diskNumber: 1 }));
    expect(disks).toEqual({ ok: false, problem: { code: 'zip_unsupported' } });
  });

  it('refuses a wrong CRC-32 (Z10)', async () => {
    const result = await read(buildZip([{ name: 'c.md', data: 'hello', crc: 1 }]));
    expect(result).toEqual({ ok: false, problem: { code: 'entry_crc', path: 'c.md' } });
  });

  it('refuses an archive over 16 MiB before reading it (Z11)', async () => {
    const blob = { size: 16 * MIB + 1, arrayBuffer: jest.fn() } as unknown as Blob;
    const result = await readZipEntries(blob);
    expect(result).toEqual({ ok: false, problem: { code: 'zip_too_large' } });
    expect(blob.arrayBuffer).not.toHaveBeenCalled();
  });

  it('refuses something that is not a zip', async () => {
    const result = await read(Buffer.from('not a zip at all, just text'));
    expect(result).toEqual({ ok: false, problem: { code: 'zip_corrupt' } });
  });

  describe("each entry's data, through its local header", () => {
    it('refuses a local header without its signature', async () => {
      const bytes = buildZip([{ name: 'a.md', data: 'a' }]);
      bytes.writeUInt32LE(0, 0);
      const result = await read(bytes);
      expect(result).toEqual({ ok: false, problem: { code: 'zip_corrupt', path: 'a.md' } });
    });

    it('refuses a local header offset outside the archive', async () => {
      const result = await read(buildZip([{ name: 'a.md', data: 'a', localOffset: 0x7fffffff }]));
      expect(result).toEqual({ ok: false, problem: { code: 'zip_corrupt', path: 'a.md' } });
    });

    it('refuses data that runs past the start of the central directory', async () => {
      const bytes = buildZip([{ name: 'a.md', data: 'abc', method: 0 }]);
      // The central record's sizes, made larger: the data would run on into the central directory.
      const cd = bytes.readUInt32LE(bytes.length - 6);
      bytes.writeUInt32LE(1000, cd + 20);
      bytes.writeUInt32LE(1000, cd + 24);
      const result = await read(bytes);
      expect(result).toEqual({ ok: false, problem: { code: 'zip_corrupt', path: 'a.md' } });
    });

    it('refuses two entries whose data overlaps', async () => {
      // a.md's stored data holds a whole local header for b.md; b.md's central record points into it.
      const inner = Buffer.alloc(30);
      inner.writeUInt32LE(0x04034b50, 0);
      inner.writeUInt16LE(0x800, 6);
      inner.writeUInt32LE(crc32(new TextEncoder().encode('xyz')), 14);
      inner.writeUInt32LE(3, 18);
      inner.writeUInt32LE(3, 22);
      inner.writeUInt16LE(4, 26);
      const hidden = Buffer.concat([inner, Buffer.from('b.md'), Buffer.from('xyz')]);
      const result = await read(
        buildZip([
          { name: 'a.md', data: hidden, method: 0 },
          { name: 'b.md', data: 'xyz', method: 0, localOffset: 30 + 'a.md'.length },
        ]),
      );
      expect(result).toEqual({ ok: false, problem: { code: 'zip_corrupt', path: 'b.md' } });
    });

    it("refuses a local header whose name isn't the central directory's", async () => {
      const result = await read(buildZip([{ name: 'a.md', data: 'a', localName: 'b.md' }]));
      expect(result).toEqual({ ok: false, problem: { code: 'zip_corrupt', path: 'a.md' } });
    });
  });

  describe('duplicate paths', () => {
    it('refuses the same path twice', async () => {
      const result = await read(
        buildZip([
          { name: 'a.md', data: 'a' },
          { name: 'a.md', data: 'b' },
        ]),
      );
      expect(result).toEqual({ ok: false, problem: { code: 'entry_duplicate', path: 'a.md' } });
    });

    it('refuses two paths that differ only in case', async () => {
      const result = await read(
        buildZip([
          { name: 'A.md', data: 'a' },
          { name: 'a.md', data: 'b' },
        ]),
      );
      expect(result).toEqual({ ok: false, problem: { code: 'entry_duplicate', path: 'a.md' } });
    });

    it('refuses two paths that differ only in Unicode form (NFC and NFD)', async () => {
      const nfc = 'caf\u00e9.md';
      const nfd = 'cafe\u0301.md';
      const result = await read(
        buildZip([
          { name: nfc, data: 'a' },
          { name: nfd, data: 'b' },
        ]),
      );
      expect(result).toEqual({ ok: false, problem: { code: 'entry_duplicate', path: nfd } });
    });
  });

  describe('macOS metadata', () => {
    it('leaves out a top-level __MACOSX tree and .DS_Store at any depth, and lists them', async () => {
      const result = await read(
        buildZip([
          { name: 'SKILL.md', data: '# S' },
          { name: '__MACOSX/', data: '' },
          { name: '__MACOSX/._SKILL.md', data: 'meta' },
          { name: '.DS_Store', data: 'x' },
          { name: 'references/.DS_Store', data: 'x' },
          { name: 'references/x.md', data: 'x' },
        ]),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.entries.map((entry) => entry.path)).toEqual(['SKILL.md', 'references/x.md']);
      expect(result.leftOut).toEqual(['__MACOSX/._SKILL.md', '.DS_Store', 'references/.DS_Store']);
    });

    it('does not drop __MACOSX below the top, ._foo at the top, or .DS_Store.md', async () => {
      const result = await read(
        buildZip([
          { name: 'SKILL.md', data: '# S' },
          { name: 'refs/__MACOSX/x.md', data: 'x' },
          { name: '._foo', data: 'x' },
          { name: '.DS_Store.md', data: 'x' },
        ]),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.leftOut).toEqual([]);
      expect(result.entries.map((entry) => entry.path)).toEqual([
        'SKILL.md',
        'refs/__MACOSX/x.md',
        '._foo',
        '.DS_Store.md',
      ]);
      // Kept, so the hidden ones are refused by name before anything is sent.
      const skill = skillFromEntries(result.entries);
      expect(skill.ok).toBe(true);
      if (!skill.ok) return;
      expect(precheckSkillFiles(skill.files)).toEqual([
        { code: 'path_hidden', path: '._foo' },
        { code: 'path_hidden', path: '.DS_Store.md' },
      ]);
    });

    it('refuses a bad name or a link even under __MACOSX', async () => {
      const parent = await read(buildZip([{ name: '__MACOSX/../x', data: 'x' }]));
      expect(parent.ok === false && parent.problem.code).toBe('entry_name_parent');
      const link = await read(
        buildZip([{ name: '__MACOSX/k', data: 'x', method: 0, external: (0o120777 << 16) >>> 0 }]),
      );
      expect(link.ok === false && link.problem.code).toBe('entry_link');
    });
  });
});

/** A file from a folder picker: its path includes the chosen folder's name. */
function picked(path: string, content: string | Uint8Array, size?: number) {
  const blob = new Blob([typeof content === 'string' ? content : new Uint8Array(content)]);
  const file = Object.assign(blob, {
    name: path.split('/').pop() as string,
    webkitRelativePath: path,
  });
  if (size !== undefined) Object.defineProperty(file, 'size', { value: size });
  return file;
}

describe('the folder reader', () => {
  it("takes the chosen folder's own name off every path, and leaves out .DS_Store (C5)", async () => {
    const result = await readFolderEntries([
      picked('my-skill/SKILL.md', '# S'),
      picked('my-skill/files/references/x.md', 'x'),
      picked('my-skill/.DS_Store', 'meta'),
      picked('my-skill/files/.DS_Store', 'meta'),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.entries.map((entry) => entry.path)).toEqual([
      'SKILL.md',
      'files/references/x.md',
    ]);
    expect(result.leftOut).toEqual(['.DS_Store', 'files/.DS_Store']);
  });

  it('checks the count and sizes before reading any file (F3)', async () => {
    // Each file gets a read probe: the reader uses a Blob's arrayBuffer when there is one.
    const probed = (file: ReturnType<typeof picked>) =>
      Object.assign(file, { arrayBuffer: jest.fn(async () => new ArrayBuffer(0)) });
    const many = Array.from({ length: 1001 }, (_, index) => probed(picked(`s/f${index}`, 'x')));
    expect(await readFolderEntries(many)).toEqual({
      ok: false,
      problem: { code: 'folder_too_many' },
    });
    const big = [
      probed(picked('s/SKILL.md', '# S')),
      probed(picked('s/big.bin', 'x', 2 * MIB + 1)),
    ];
    expect(await readFolderEntries(big)).toEqual({
      ok: false,
      problem: { code: 'entry_too_large', path: 'big.bin' },
    });
    const total = Array.from({ length: 5 }, (_, index) =>
      probed(picked(`s/f${index}`, 'x', Math.floor(1.9 * MIB))),
    );
    expect(await readFolderEntries(total)).toEqual({
      ok: false,
      problem: { code: 'folder_too_large' },
    });
    for (const file of [...many, ...big, ...total]) expect(file.arrayBuffer).not.toHaveBeenCalled();
  });
});

const entry = (path: string, content: string | Uint8Array): UploadEntry => ({
  path,
  bytes: typeof content === 'string' ? new TextEncoder().encode(content) : content,
});

describe('the skill in an upload: its layout and fields (C5, C6)', () => {
  it("MindStone's layout: the files are what is under files/, SKILL.md and skill.json never are", () => {
    const skill = skillFromEntries([
      entry('SKILL.md', '# Receipts\n\nRead references/x.md'),
      entry(
        'skill.json',
        JSON.stringify({ id: 'receipts', label: 'Receipts', description: 'Checks' }),
      ),
      entry('files/references/x.md', 'x'),
      entry('files/scripts/check.py', 'print(1)'),
    ]);
    expect(skill.ok).toBe(true);
    if (!skill.ok) return;
    expect(skill.layout).toBe('mindstone');
    expect(skill.files.map((file) => file.path)).toEqual(['references/x.md', 'scripts/check.py']);
    expect(skill.instructions).toBe('# Receipts\n\nRead references/x.md');
  });

  it("Claude's layout: everything beside SKILL.md is a file at the same path", () => {
    const skill = skillFromEntries([
      entry(
        'SKILL.md',
        '---\nname: pdf-tools\ndescription: >\n  Works with\n  PDFs\n---\n# PDF tools\n',
      ),
      entry('references/x.md', 'x'),
      entry('LICENSE.txt', 'MIT'),
    ]);
    expect(skill.ok).toBe(true);
    if (!skill.ok) return;
    expect(skill.layout).toBe('claude');
    expect(skill.files.map((file) => file.path)).toEqual(['references/x.md', 'LICENSE.txt']);
    expect(skill.meta).toEqual({
      id: 'pdf-tools',
      label: 'PDF tools',
      description: 'Works with PDFs',
    });
  });

  it('reads a zip whose skill is in one folder from that folder', () => {
    const skill = skillFromEntries([
      entry('receipts/SKILL.md', '# R'),
      entry('receipts/refs/a.md', 'a'),
    ]);
    expect(skill.ok && skill.files.map((file) => file.path)).toEqual(['refs/a.md']);
  });

  it("refuses something beside SKILL.md in MindStone's layout, with its name", () => {
    const skill = skillFromEntries([
      entry('SKILL.md', '# S'),
      entry('files/a.md', 'a'),
      entry('notes.md', 'n'),
    ]);
    expect(skill).toEqual({ ok: false, problem: { code: 'stray_top', path: 'notes.md' } });
  });

  it('refuses an upload without SKILL.md', () => {
    expect(skillFromEntries([entry('skill.md', '# S')])).toEqual({
      ok: false,
      problem: { code: 'no_skill_md' },
    });
  });

  it('takes skill.json over the SKILL.md header, and the header over the first heading', () => {
    const skill = skillFromEntries([
      entry(
        'SKILL.md',
        '---\nname: from-header\ndescription: header words\n---\n# Heading label\n',
      ),
      entry(
        'skill.json',
        JSON.stringify({
          id: 'from-json',
          description: 'json words',
          goal: 'A goal',
          whenToUse: ['when x', ''],
          outputs: [],
          version: '9.9.9',
        }),
      ),
    ]);
    expect(skill.ok && skill.meta).toEqual({
      id: 'from-json',
      label: 'Heading label',
      description: 'json words',
      goal: 'A goal',
      whenToUse: ['when x'],
    });
  });

  it("refuses a skill.json files list that doesn't match the upload, naming the path", () => {
    const sha = 'a'.repeat(64);
    const base = [entry('SKILL.md', '# S'), entry('files/a.md', 'abc')];
    const listed = (files: unknown) => entry('skill.json', JSON.stringify({ files }));
    expect(skillFromEntries([...base, listed([{ path: 'b.md', size: 3, sha256: sha }])])).toEqual({
      ok: false,
      problem: { code: 'skill_json_files_mismatch', path: 'a.md' },
    });
    expect(skillFromEntries([...base, listed([{ path: 'a.md', size: 4, sha256: sha }])])).toEqual({
      ok: false,
      problem: { code: 'skill_json_files_mismatch', path: 'a.md' },
    });
    expect(
      skillFromEntries([
        ...base,
        listed([
          { path: 'a.md', size: 3, sha256: sha },
          { path: 'gone.md', size: 1, sha256: sha },
        ]),
      ]),
    ).toEqual({ ok: false, problem: { code: 'skill_json_files_mismatch', path: 'gone.md' } });
    // A matching list sends its sha256 with each file: the gateway checks it against the content.
    const matched = skillFromEntries([...base, listed([{ path: 'a.md', size: 3, sha256: sha }])]);
    expect(matched.ok && matched.files[0].sha256).toBe(sha);
  });

  it('refuses SKILL.md over 16,000 characters, and SKILL.md that is empty or not UTF-8', () => {
    expect(skillFromEntries([entry('SKILL.md', 'a'.repeat(16_001))])).toEqual({
      ok: false,
      problem: { code: 'skill_md_too_long', path: 'SKILL.md' },
    });
    expect(skillFromEntries([entry('SKILL.md', '  \n')])).toEqual({
      ok: false,
      problem: { code: 'skill_md_empty', path: 'SKILL.md' },
    });
    expect(skillFromEntries([entry('SKILL.md', new Uint8Array([0xff, 0xfe, 0x00]))])).toEqual({
      ok: false,
      problem: { code: 'skill_md_not_utf8', path: 'SKILL.md' },
    });
  });

  it('refuses a skill.json that is not a JSON object', () => {
    expect(skillFromEntries([entry('SKILL.md', '# S'), entry('skill.json', '[1]')])).toEqual({
      ok: false,
      problem: { code: 'skill_json_invalid', path: 'skill.json' },
    });
  });
});

describe("the Console's pre-check, for feedback only (C4)", () => {
  const file = (path: string, size = 1) => ({ path, bytes: new Uint8Array(size) });

  it('passes ordinary files', () => {
    expect(precheckSkillFiles([file('references/x.md'), file('scripts/run.py')])).toEqual([]);
  });

  it('names each problem with its path', () => {
    expect(
      precheckSkillFiles([
        file('/abs'),
        file('a/../b'),
        file('a\\b'),
        file('C:/x'),
        file('a//b'),
        file('.hidden'),
        file('refs/.git/config'),
        file('big.bin', 2 * MIB + 1),
        file('Dup.md'),
        file('dup.md'),
      ]),
    ).toEqual([
      { code: 'path_absolute', path: '/abs' },
      { code: 'path_parent', path: 'a/../b' },
      { code: 'path_backslash', path: 'a\\b' },
      { code: 'path_drive', path: 'C:/x' },
      { code: 'path_empty_part', path: 'a//b' },
      { code: 'path_hidden', path: '.hidden' },
      { code: 'path_hidden', path: 'refs/.git/config' },
      { code: 'file_too_large', path: 'big.bin' },
      { code: 'path_duplicate', path: 'dup.md' },
    ]);
  });

  it('checks the count and the total', () => {
    const many = Array.from({ length: 201 }, (_, index) => file(`f${index}`));
    expect(precheckSkillFiles(many)).toEqual([{ code: 'too_many_files' }]);
    const heavy = Array.from({ length: 5 }, (_, index) => file(`f${index}`, 2 * MIB));
    expect(precheckSkillFiles(heavy)).toEqual([{ code: 'total_too_large' }]);
  });
});

describe('what goes to the gateway (C9)', () => {
  it("encodes canonical base64, the same as Node's, at every length", () => {
    const random = new Uint8Array(70_000).map((_, index) => (index * 7919 + 13) % 256);
    for (const length of [0, 1, 2, 3, 4, 5, 70_000]) {
      const bytes = random.subarray(0, length);
      expect(toBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    }
  });

  it('sends the fields, SKILL.md as the instructions, and each file as path and contentBase64 only', () => {
    const body = uploadDraftBody(
      { id: 'receipts', label: 'Receipts', description: 'Checks', whenToUse: ['w'] },
      '# Receipts',
      [{ path: 'references/x.md', bytes: new TextEncoder().encode('hi') }],
      false,
    );
    expect(body).toEqual({
      id: 'receipts',
      label: 'Receipts',
      description: 'Checks',
      whenToUse: ['w'],
      instructions: '# Receipts',
      files: [{ path: 'references/x.md', contentBase64: 'aGk=' }],
    });
    const forced = uploadDraftBody({ id: 'a', label: 'A', description: 'd' }, '# A', [], true);
    expect(forced.force).toBe(true);
    expect(forced.files).toEqual([]);
  });
});
