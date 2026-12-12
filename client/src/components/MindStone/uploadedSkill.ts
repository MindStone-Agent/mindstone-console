/**
 * A skill with files (MindStone-Agent #403), uploaded on the Skills page: a folder or a zip, read here
 * in the browser into `{ path, bytes }` entries, turned into the draft request the gateway takes
 * (`POST /admin/skills/drafts` with `files: [{ path, contentBase64 }]`, paths relative to `files/`).
 *
 * The gateway is the authority on every file rule (MindStone-Agent core skills/code.ts): it decodes,
 * checks and refuses. Nothing here writes a file anywhere or joins a path to a folder. What this module
 * checks is for the Admin's feedback before anything is sent: the limits, and paths that are plainly
 * wrong. Those checks are a convenience, never the guard; a refusal from the gateway is shown either way.
 *
 * The zip reader treats the archive as untrusted: names come from the central directory and are checked
 * before anything is inflated; links and other special entries are refused; the declared sizes are
 * capped before inflating. The deflate data goes to the browser's inflater in small slices, each only
 * when the reader wants more, so the bytes inflated are counted as they come and stop near an entry's
 * declared size and near the cap for all entries (browserInflateRaw).
 */

/**
 * The gateway's limits (core skills/code.ts SKILL_FILES_LIMITS, the admin API), and this page's own read
 * caps. Keep the first five the same as the gateway's: if it raises one, this page's pre-check would hold
 * back what the gateway accepts (the gateway still decides either way).
 */
export const SKILL_UPLOAD_LIMITS = {
  /** Files in one skill. */
  maxFiles: 200,
  /** Bytes in one file. */
  maxFileBytes: 2 * 1024 * 1024,
  /** Bytes in all of one skill's files. */
  maxTotalBytes: 8 * 1024 * 1024,
  /** Characters of SKILL.md the admin API takes as `instructions`. */
  maxInstructionsChars: 16_000,
  /** Bytes of a skill.json read. */
  maxSkillJsonBytes: 256 * 1024,
  /** Bytes of a zip archive read at all. */
  maxArchiveBytes: 16 * 1024 * 1024,
  /** Entries in a zip's central directory (files, folders and anything left out). */
  maxZipEntries: 1000,
  /** Bytes read from a folder in all: the files plus room for SKILL.md and skill.json. */
  maxReadBytes: 8.5 * 1024 * 1024,
  /** A zip's declared sizes in all, checked before anything is inflated. */
  maxDeclaredBytes: 8.5 * 1024 * 1024,
  /** Bytes actually inflated from a zip in all, counted as they come: a second cap, whatever was declared. */
  maxInflatedBytes: 8.5 * 1024 * 1024,
  /** Entries a chosen folder may hold before any is read. */
  maxFolderEntries: 1000,
} as const;

/** Why an upload can't go on, as a code the page words, with the path it is about. */
export type UploadProblemCode =
  | 'zip_too_large'
  | 'zip_corrupt'
  | 'zip_unsupported'
  | 'zip_too_many_entries'
  | 'zip_total_too_large'
  | 'zip_inflated_too_large'
  | 'zip_no_inflate'
  | 'entry_name_absolute'
  | 'entry_name_parent'
  | 'entry_name_backslash'
  | 'entry_name_drive'
  | 'entry_name_invalid'
  | 'entry_link'
  | 'entry_special'
  | 'entry_encrypted'
  | 'entry_method'
  | 'entry_too_large'
  | 'entry_size_mismatch'
  | 'entry_crc'
  | 'entry_duplicate'
  | 'folder_too_many'
  | 'folder_too_large'
  | 'no_skill_md'
  | 'stray_top'
  | 'skill_md_not_utf8'
  | 'skill_md_empty'
  | 'skill_md_too_long'
  | 'skill_json_too_large'
  | 'skill_json_invalid'
  | 'skill_json_files_mismatch'
  | 'too_many_files'
  | 'file_too_large'
  | 'total_too_large'
  | 'path_absolute'
  | 'path_parent'
  | 'path_backslash'
  | 'path_drive'
  | 'path_empty_part'
  | 'path_hidden'
  | 'path_duplicate';

export type UploadProblem = { code: UploadProblemCode; path?: string };
export type UploadEntry = { path: string; bytes: Uint8Array };
/** What was read: the entries, and what was left out (macOS metadata), by path. */
export type ReadResult =
  | { ok: true; entries: UploadEntry[]; leftOut: string[] }
  | { ok: false; problem: UploadProblem };

/** One inflate: the raw deflate data in, the bytes out as they come; `cancel` stops it. */
export type InflateRaw = (data: Uint8Array) => {
  read: () => Promise<{ done: boolean; value?: Uint8Array }>;
  cancel: () => void;
};

/**
 * Deflate data goes to the browser's inflater this many bytes at a time. Deflate expands at most about
 * 1032 to 1, so one slice inflates to about 1 MiB at most.
 */
export const INFLATE_SLICE_BYTES = 1024;

/**
 * Raw deflate through the browser's DecompressionStream; undefined where the browser has none.
 *
 * A browser inflates each chunk written to it in full, and queues all of that output, before any of it
 * can be read. So the data never goes in at once: each read asks for output, and only when nothing
 * already inflated answers it is the next slice written. The reader (readZipEntries) asks again only
 * while its counts are under the caps, and cancels both sides at a cap, so no more than one slice's
 * output is ever inflated past what was counted.
 */
export function browserInflateRaw(): InflateRaw | undefined {
  const Stream = (globalThis as { DecompressionStream?: new (format: string) => TransformStream })
    .DecompressionStream;
  if (typeof Stream !== 'function') return undefined;
  return (data) => {
    const stream = new Stream('deflate-raw');
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader() as ReadableStreamDefaultReader<Uint8Array>;
    // A failure on the writing side comes back on the reading side too; it is read there.
    writer.closed.catch(() => undefined);
    let fed = 0;
    let closed = false;
    let stopped = false;
    const read = async (): Promise<{ done: boolean; value?: Uint8Array }> => {
      if (stopped) return { done: true };
      const next = reader.read();
      let answered = false;
      next.then(
        () => (answered = true),
        () => (answered = true),
      );
      // Output already inflated answers the read within this turn: it gets the turn before any slice.
      await Promise.resolve();
      while (!answered && !stopped) {
        if (fed < data.length) {
          const slice = data.subarray(fed, fed + INFLATE_SLICE_BYTES);
          fed += slice.length;
          try {
            await writer.write(slice);
          } catch {
            break;
          }
        } else {
          if (!closed) {
            closed = true;
            writer.close().catch(() => undefined);
          }
          break;
        }
        await Promise.resolve();
      }
      return next;
    };
    return {
      read,
      cancel: () => {
        stopped = true;
        reader.cancel().catch(() => undefined);
        writer.abort().catch(() => undefined);
      },
    };
  };
}

async function blobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Two paths that are one file on a disk that ignores case, or the same once Unicode-normalized (NFC). */
function clashKey(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

/**
 * What is wrong with a zip entry's name, if anything. Names are untrusted: an absolute path, a `..`
 * part, a backslash, a drive letter, a control character or an empty part is refused. A folder entry
 * ends in `/`.
 */
export function zipEntryNameProblem(name: string): UploadProblemCode | undefined {
  // eslint-disable-next-line no-control-regex
  if (name.length === 0 || /[\u0000-\u001f\u007f]/.test(name)) return 'entry_name_invalid';
  if (name.includes('\\')) return 'entry_name_backslash';
  if (name.startsWith('/')) return 'entry_name_absolute';
  if (/^[A-Za-z]:/.test(name)) return 'entry_name_drive';
  const parts = (name.endsWith('/') ? name.slice(0, -1) : name).split('/');
  if (parts.some((part) => part === '..')) return 'entry_name_parent';
  if (parts.some((part) => part === '' || part === '.')) return 'entry_name_invalid';
  return undefined;
}

/**
 * macOS metadata the page leaves out rather than refuses, by its exact shape: a `.DS_Store` file at any
 * depth, and in a zip, the `__MACOSX/` tree at the top. Every other hidden name is refused.
 */
export function isMacMetadata(path: string, inZip: boolean): boolean {
  const parts = path.split('/');
  if (parts[parts.length - 1] === '.DS_Store') return true;
  return inZip && parts[0] === '__MACOSX' && parts.length > 1;
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;

type CentralEntry = {
  name: string;
  isDir: boolean;
  flags: number;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
  nameBytes: Uint8Array;
};

/**
 * Read a zip archive in memory: never extracted, never written. Refused before anything is inflated:
 * an archive over the cap, a damaged or multi-disk or Zip64 archive, too many entries, a bad entry
 * name, a link or other special entry, an encrypted entry or an unsupported method, a duplicate path,
 * and declared sizes over the caps. Each entry's data is found through its local header, which must be
 * inside the archive and must not overlap another entry. While inflating, the bytes out are counted:
 * past an entry's declared size, or past the cap for all entries, it stops. CRC-32 is checked.
 */
export async function readZipEntries(
  file: Blob,
  options: { inflateRaw?: InflateRaw; limits?: Partial<typeof SKILL_UPLOAD_LIMITS> } = {},
): Promise<ReadResult> {
  // `limits` is for the tests, which check each cap on its own.
  const limits = { ...SKILL_UPLOAD_LIMITS, ...options.limits };
  const refuse = (code: UploadProblemCode, path?: string): ReadResult => ({
    ok: false,
    problem: path === undefined ? { code } : { code, path },
  });
  if (file.size > limits.maxArchiveBytes) return refuse('zip_too_large');
  const bytes = await blobBytes(file);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);

  // The end record: the last one whose comment runs exactly to the end of the archive.
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at -= 1) {
    if (u32(at) === SIG_END && at + 22 + u16(at + 20) === bytes.length) {
      end = at;
      break;
    }
  }
  if (end < 0) return refuse('zip_corrupt');
  if (end >= 20 && u32(end - 20) === SIG_ZIP64_LOCATOR) return refuse('zip_unsupported');
  const disk = u16(end + 4);
  const cdDisk = u16(end + 6);
  const entriesHere = u16(end + 8);
  const entries = u16(end + 10);
  const cdSize = u32(end + 12);
  const cdOffset = u32(end + 16);
  if (disk !== 0 || cdDisk !== 0 || entriesHere !== entries) return refuse('zip_unsupported');
  if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return refuse('zip_unsupported');
  }
  if (entries > limits.maxZipEntries) return refuse('zip_too_many_entries');
  if (cdOffset + cdSize > end) return refuse('zip_corrupt');

  // The central directory: every entry's name, type and sizes, checked before anything is inflated.
  const central: CentralEntry[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let at = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let i = 0; i < entries; i += 1) {
    if (at + 46 > cdEnd || u32(at) !== SIG_CENTRAL) return refuse('zip_corrupt');
    const madeBy = u16(at + 4) >> 8;
    const flags = u16(at + 8);
    const method = u16(at + 10);
    const crc = u32(at + 16);
    const compressedSize = u32(at + 20);
    const size = u32(at + 24);
    const nameLength = u16(at + 28);
    const extraLength = u16(at + 30);
    const commentLength = u16(at + 32);
    const external = u32(at + 38);
    const localOffset = u32(at + 42);
    const next = at + 46 + nameLength + extraLength + commentLength;
    if (next > cdEnd) return refuse('zip_corrupt');
    const nameBytes = bytes.subarray(at + 46, at + 46 + nameLength);
    let name: string;
    try {
      name = decoder.decode(nameBytes);
    } catch {
      return refuse('entry_name_invalid');
    }
    // eslint-disable-next-line no-control-regex
    const shown = name.replace(/[\u0000-\u001f\u007f]/g, '?').slice(0, 200);
    const nameProblem = zipEntryNameProblem(name);
    if (nameProblem) return refuse(nameProblem, shown);
    // Unix (3) and macOS (19) keep the file type in the high 16 bits; a DOS reparse point is a link too.
    if (madeBy === 3 || madeBy === 19) {
      const type = (external >>> 16) & 0o170000;
      if (type === 0o120000) return refuse('entry_link', shown);
      if (type !== 0 && type !== 0o100000 && type !== 0o040000)
        return refuse('entry_special', shown);
    }
    if (external & 0x400) return refuse('entry_link', shown);
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      return refuse('zip_unsupported', shown);
    }
    if (flags & 0x1) return refuse('entry_encrypted', shown);
    const isDir = name.endsWith('/');
    if (!isDir && method !== 0 && method !== 8) return refuse('entry_method', shown);
    central.push({
      name,
      isDir,
      flags,
      method,
      crc,
      compressedSize,
      size,
      localOffset,
      nameBytes,
    });
    at = next;
  }

  // Each entry's data, through its local header: inside the archive, before the central directory,
  // with the central directory's name, and overlapping no other entry.
  const ranges: Array<{ start: number; end: number; name: string; dataStart: number }> = [];
  for (const entry of central) {
    const start = entry.localOffset;
    if (start + 30 > cdOffset || u32(start) !== SIG_LOCAL) return refuse('zip_corrupt', entry.name);
    const localNameLength = u16(start + 26);
    const localExtraLength = u16(start + 28);
    const dataStart = start + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > cdOffset) return refuse('zip_corrupt', entry.name);
    const localName = bytes.subarray(start + 30, start + 30 + localNameLength);
    if (
      localName.length !== entry.nameBytes.length ||
      localName.some((byte, index) => byte !== entry.nameBytes[index])
    ) {
      return refuse('zip_corrupt', entry.name);
    }
    ranges.push({ start, end: dataEnd, name: entry.name, dataStart });
  }
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i].start < sorted[i - 1].end) return refuse('zip_corrupt', sorted[i].name);
  }

  // What is kept, what is left out, duplicates, and the declared sizes, all before inflating.
  const leftOut: string[] = [];
  const kept: Array<{ entry: CentralEntry; dataStart: number }> = [];
  const seen = new Set<string>();
  let declared = 0;
  central.forEach((entry, index) => {
    if (entry.isDir) return;
    if (isMacMetadata(entry.name, true)) {
      leftOut.push(entry.name);
      return;
    }
    kept.push({ entry, dataStart: ranges[index].dataStart });
  });
  for (const { entry } of kept) {
    const key = clashKey(entry.name);
    if (seen.has(key)) return refuse('entry_duplicate', entry.name);
    seen.add(key);
    if (entry.size > limits.maxFileBytes) return refuse('entry_too_large', entry.name);
    declared += entry.size;
  }
  if (declared > limits.maxDeclaredBytes) return refuse('zip_total_too_large');

  // Inflate, counting: no more than an entry's declared size, and no more than the cap in all.
  const inflateRaw = options.inflateRaw ?? browserInflateRaw();
  const result: UploadEntry[] = [];
  let inflated = 0;
  for (const { entry, dataStart } of kept) {
    const data = bytes.subarray(dataStart, dataStart + entry.compressedSize);
    const out = new Uint8Array(entry.size);
    let produced = 0;
    if (entry.method === 0) {
      if (entry.compressedSize !== entry.size) return refuse('entry_size_mismatch', entry.name);
      inflated += data.length;
      if (inflated > limits.maxInflatedBytes) return refuse('zip_inflated_too_large');
      out.set(data);
      produced = data.length;
    } else {
      if (!inflateRaw) return refuse('zip_no_inflate');
      const stream = inflateRaw(data);
      for (;;) {
        let chunk: { done: boolean; value?: Uint8Array };
        try {
          chunk = await stream.read();
        } catch {
          return refuse('zip_corrupt', entry.name);
        }
        if (chunk.done) break;
        const value = chunk.value ?? new Uint8Array(0);
        inflated += value.length;
        if (inflated > limits.maxInflatedBytes) {
          stream.cancel();
          return refuse('zip_inflated_too_large');
        }
        if (produced + value.length > entry.size) {
          stream.cancel();
          return refuse('entry_size_mismatch', entry.name);
        }
        out.set(value, produced);
        produced += value.length;
      }
    }
    if (produced !== entry.size) return refuse('entry_size_mismatch', entry.name);
    if (crc32(out) !== entry.crc) return refuse('entry_crc', entry.name);
    result.push({ path: entry.name, bytes: out });
  }
  return { ok: true, entries: result, leftOut };
}

/** A file from a folder picker (`webkitdirectory`): its path under the chosen folder. */
type PickedFile = Blob & { name: string; webkitRelativePath?: string };

/**
 * A chosen folder's files, with the folder's own name taken off, so paths are relative to the skill.
 * The count and the sizes are checked before any file is read. `.DS_Store` is left out. A browser reads
 * a linked file as the file it links to, so a link can't be seen or refused here: the page says so.
 */
export async function readFolderEntries(files: ArrayLike<PickedFile>): Promise<ReadResult> {
  const limits = SKILL_UPLOAD_LIMITS;
  if (files.length > limits.maxFolderEntries)
    return { ok: false, problem: { code: 'folder_too_many' } };
  const leftOut: string[] = [];
  const kept: Array<{ path: string; file: PickedFile }> = [];
  let total = 0;
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    const relative = file.webkitRelativePath || file.name;
    const parts = relative.split('/');
    const path = parts.length > 1 ? parts.slice(1).join('/') : parts[0];
    if (isMacMetadata(path, false)) {
      leftOut.push(path);
      continue;
    }
    if (file.size > limits.maxFileBytes) {
      return { ok: false, problem: { code: 'entry_too_large', path } };
    }
    total += file.size;
    kept.push({ path, file });
  }
  if (total > limits.maxReadBytes) return { ok: false, problem: { code: 'folder_too_large' } };
  const entries: UploadEntry[] = [];
  for (const { path, file } of kept) entries.push({ path, bytes: await blobBytes(file) });
  return { ok: true, entries, leftOut };
}

/** A skill's text fields, as the draft request carries them. */
export type SkillMeta = {
  id: string;
  label: string;
  description: string;
  goal?: string;
  whenToUse?: string[];
  outputs?: string[];
  safetyNotes?: string[];
};

/** A file to send: its path under the skill's `files/`, its bytes, and a sha256 skill.json gave for it. */
export type SkillUploadFile = UploadEntry & { sha256?: string };

export type SkillFromUpload =
  | {
      ok: true;
      layout: 'mindstone' | 'claude';
      instructions: string;
      meta: SkillMeta;
      files: SkillUploadFile[];
    }
  | { ok: false; problem: UploadProblem };

/** A YAML block or quoted scalar, read the simple way (as the gateway's CLI reads a SKILL.md header). */
function unquote(value: string): string {
  const text = value.trim();
  const double = /^"((?:[^"\\]|\\.)*)"/.exec(text);
  if (double) {
    try {
      return JSON.parse(`"${double[1]}"`) as string;
    } catch {
      return double[1];
    }
  }
  const single = /^'((?:[^']|'')*)'/.exec(text);
  if (single) return single[1].replace(/''/g, "'");
  return text.replace(/\s+#.*$/, '');
}

/** The top-level scalar keys of a SKILL.md YAML header (`---` ... `---` at the very start). */
export function frontMatter(markdown: string): Record<string, string> {
  const lines = markdown.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return {};
  const end = lines.findIndex(
    (line, index) => index > 0 && (line.trim() === '---' || line.trim() === '...'),
  );
  if (end === -1) return {};
  const fields: Record<string, string> = {};
  for (let i = 1; i < end; i += 1) {
    const match = /^([A-Za-z0-9_-]+):(?:\s+(.*))?$/.exec(lines[i]);
    if (!match) continue;
    const key = match[1];
    const raw = (match[2] ?? '').trim();
    const block = /^([|>])[-+]?\d*$/.exec(raw);
    if (block || raw === '') {
      const body: string[] = [];
      while (i + 1 < end && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')) {
        i += 1;
        body.push(lines[i].trim());
      }
      if (!block && body.some((line) => /^-\s|^[A-Za-z0-9_-]+:/.test(line))) continue;
      fields[key] =
        block?.[1] === '|' ? body.join('\n').trim() : body.join(' ').replace(/\s+/g, ' ').trim();
      continue;
    }
    fields[key] = unquote(raw);
  }
  return fields;
}

/** The first `# Heading` of a markdown body, after any YAML header. */
function firstHeading(markdown: string): string | undefined {
  const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/, '');
  return /^#\s+(.+?)\s*#*\s*$/m.exec(body)?.[1]?.trim() || undefined;
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function listField(record: Record<string, unknown>, key: string): string[] | undefined {
  const value = record[key];
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : undefined;
}

/**
 * The skill in what was uploaded, in one of the two layouts the gateway's CLI reads (SKILLS.md, "From
 * the CLI"): MindStone's (SKILL.md, an optional skill.json and a `files/` folder, nothing else at the
 * top; the files are what is under `files/`) or Claude's (no `files/` folder: everything beside SKILL.md
 * is a file at the same path). A zip that holds one folder with the skill in it is read from that
 * folder. SKILL.md and skill.json are never files. SKILL.md is the instructions, as written.
 */
export function skillFromEntries(entries: UploadEntry[]): SkillFromUpload {
  const limits = SKILL_UPLOAD_LIMITS;
  const refuse = (code: UploadProblemCode, path?: string): SkillFromUpload => ({
    ok: false,
    problem: path === undefined ? { code } : { code, path },
  });
  let list = entries;
  if (!list.some((entry) => entry.path === 'SKILL.md')) {
    const tops = new Set(list.map((entry) => entry.path.split('/')[0]));
    const [top] = [...tops];
    if (
      tops.size === 1 &&
      list.every((entry) => entry.path.includes('/')) &&
      list.some((entry) => entry.path === `${top}/SKILL.md`)
    ) {
      list = list.map((entry) => ({ ...entry, path: entry.path.slice(top.length + 1) }));
    }
  }
  const markdownEntry = list.find((entry) => entry.path === 'SKILL.md');
  if (!markdownEntry) return refuse('no_skill_md');
  const layout = list.some((entry) => entry.path.startsWith('files/')) ? 'mindstone' : 'claude';
  if (layout === 'mindstone') {
    const stray = list.find(
      (entry) =>
        entry.path !== 'SKILL.md' &&
        entry.path !== 'skill.json' &&
        !entry.path.startsWith('files/'),
    );
    if (stray) return refuse('stray_top', stray.path.split('/')[0]);
  }

  let instructions: string;
  try {
    // A leading byte-order mark is dropped, as the decoder does by default.
    instructions = new TextDecoder('utf-8', { fatal: true }).decode(markdownEntry.bytes);
  } catch {
    return refuse('skill_md_not_utf8', 'SKILL.md');
  }
  if (!instructions.trim()) return refuse('skill_md_empty', 'SKILL.md');
  if (instructions.length > limits.maxInstructionsChars)
    return refuse('skill_md_too_long', 'SKILL.md');

  let record: Record<string, unknown> = {};
  const jsonEntry = list.find((entry) => entry.path === 'skill.json');
  if (jsonEntry) {
    if (jsonEntry.bytes.length > limits.maxSkillJsonBytes) {
      return refuse('skill_json_too_large', 'skill.json');
    }
    try {
      const parsed: unknown = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(jsonEntry.bytes),
      );
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return refuse('skill_json_invalid', 'skill.json');
      }
      record = parsed as Record<string, unknown>;
    } catch {
      return refuse('skill_json_invalid', 'skill.json');
    }
  }

  const files: SkillUploadFile[] = (
    layout === 'mindstone'
      ? list
          .filter((entry) => entry.path.startsWith('files/'))
          .map((entry) => ({ path: entry.path.slice('files/'.length), bytes: entry.bytes }))
      : list.filter((entry) => entry.path !== 'SKILL.md' && entry.path !== 'skill.json')
  ).filter((entry) => entry.path.length > 0);

  // A files list in skill.json must name exactly the files uploaded, with their sizes; each sha256 it
  // gives goes with its file, and the gateway checks it against the content.
  if (record.files !== undefined) {
    if (!Array.isArray(record.files)) return refuse('skill_json_invalid', 'skill.json');
    const listed = new Map<string, { size: unknown; sha256: unknown }>();
    for (const item of record.files) {
      if (
        !item ||
        typeof item !== 'object' ||
        typeof (item as { path?: unknown }).path !== 'string'
      ) {
        return refuse('skill_json_invalid', 'skill.json');
      }
      const { path, size, sha256 } = item as { path: string; size: unknown; sha256: unknown };
      if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
        return refuse('skill_json_invalid', path);
      }
      listed.set(path, { size, sha256 });
    }
    for (const file of files) {
      const entry = listed.get(file.path);
      if (!entry || entry.size !== file.bytes.length) {
        return refuse('skill_json_files_mismatch', file.path);
      }
      file.sha256 = entry.sha256 as string;
    }
    const missing = [...listed.keys()].find((path) => !files.some((file) => file.path === path));
    if (missing !== undefined) return refuse('skill_json_files_mismatch', missing);
  }

  const header = frontMatter(instructions);
  const id = stringField(record, 'id') ?? header.name ?? '';
  const description = stringField(record, 'description') ?? header.description ?? '';
  const meta: SkillMeta = {
    id: id.trim(),
    label: (stringField(record, 'label') ?? firstHeading(instructions) ?? id).trim(),
    description: description.replace(/\s+/g, ' ').trim(),
  };
  const goal = stringField(record, 'goal');
  if (goal !== undefined) meta.goal = goal;
  for (const key of ['whenToUse', 'outputs', 'safetyNotes'] as const) {
    const value = listField(record, key);
    if (value && value.length > 0) meta[key] = value;
  }
  return { ok: true, layout, instructions, meta, files };
}

/** What is plainly wrong with a file's path, for the Admin's feedback only: the gateway has the rules. */
function pathProblem(path: string): UploadProblemCode | undefined {
  if (path.includes('\\')) return 'path_backslash';
  if (path.startsWith('/')) return 'path_absolute';
  if (/^[A-Za-z]:/.test(path)) return 'path_drive';
  const parts = path.split('/');
  if (parts.some((part) => part === '..')) return 'path_parent';
  if (parts.some((part) => part === '')) return 'path_empty_part';
  if (parts.some((part) => part.startsWith('.'))) return 'path_hidden';
  return undefined;
}

/**
 * The Console's pre-check of the files to send, for feedback before anything goes: the count and the
 * size limits, plainly wrong paths, and paths that clash. A convenience only: it is not the gateway's
 * rule set, and whatever it lets through, the gateway still checks (its refusal is shown).
 */
export function precheckSkillFiles(files: SkillUploadFile[]): UploadProblem[] {
  const limits = SKILL_UPLOAD_LIMITS;
  const problems: UploadProblem[] = [];
  if (files.length > limits.maxFiles) problems.push({ code: 'too_many_files' });
  let total = 0;
  const seen = new Set<string>();
  for (const file of files) {
    const problem = pathProblem(file.path);
    if (problem) problems.push({ code: problem, path: file.path });
    if (file.bytes.length > limits.maxFileBytes) {
      problems.push({ code: 'file_too_large', path: file.path });
    }
    const key = clashKey(file.path);
    if (seen.has(key)) problems.push({ code: 'path_duplicate', path: file.path });
    seen.add(key);
    total += file.bytes.length;
  }
  if (total > limits.maxTotalBytes) problems.push({ code: 'total_too_large' });
  return problems;
}

/** Bytes as base64, the canonical form the gateway takes: the standard alphabet, padded. */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}

/** The draft request: the skill's fields, SKILL.md as its instructions, and every file. */
export function uploadDraftBody(
  meta: SkillMeta,
  instructions: string,
  files: SkillUploadFile[],
  force: boolean,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    id: meta.id.trim(),
    label: meta.label.trim(),
    description: meta.description.trim(),
  };
  if (meta.goal !== undefined) body.goal = meta.goal;
  for (const key of ['whenToUse', 'outputs', 'safetyNotes'] as const) {
    if (meta[key]) body[key] = meta[key];
  }
  body.instructions = instructions;
  body.files = files.map((file) => ({
    path: file.path,
    contentBase64: toBase64(file.bytes),
    ...(file.sha256 ? { sha256: file.sha256 } : {}),
  }));
  if (force) body.force = true;
  return body;
}

/** A refusal of a skill's files from the gateway (`invalid_files`), as the page shows it. */
export function filesRefusal(error: unknown): { reason: string; path?: string } | undefined {
  const data = (
    error as { response?: { data?: { code?: unknown; error?: unknown; path?: unknown } } }
  )?.response?.data;
  if (data?.code !== 'invalid_files' || typeof data.error !== 'string') return undefined;
  return {
    reason: data.error,
    ...(typeof data.path === 'string' ? { path: data.path } : {}),
  };
}
