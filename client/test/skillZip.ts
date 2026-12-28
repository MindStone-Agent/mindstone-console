/**
 * Zip archives built byte by byte for the upload tests (MindStone-Agent #403), so a header can say
 * anything: a link's mode, a size that isn't the data's, a wrong CRC, a name the local header doesn't
 * share, an offset into another entry. Stored or deflated (Node's zlib).
 */
import { deflateRawSync } from 'zlib';
import { crc32 } from '~/components/MindStone/uploadedSkill';

export type ZipSpec = {
  name: string;
  data?: Buffer | string;
  /** 0 stored, 8 deflate (the default for a file with data). */
  method?: number;
  /** The high byte of "version made by": 3 is Unix. */
  madeBy?: number;
  external?: number;
  flags?: number;
  /** The uncompressed size the headers declare (the real one by default). */
  size?: number;
  crc?: number;
  /** The name the local header carries (the central name by default). */
  localName?: string;
  /** The local header offset the central directory gives (the real one by default). */
  localOffset?: number;
  /** Raw name bytes in place of the UTF-8 of `name`. */
  nameBytes?: Buffer;
};

export function buildZip(
  specs: ZipSpec[],
  options: { entries?: number; zip64Locator?: boolean; diskNumber?: number } = {},
): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const spec of specs) {
    const raw = Buffer.from(spec.data ?? '');
    const isDir = spec.name.endsWith('/');
    const method = spec.method ?? (isDir || raw.length === 0 ? 0 : 8);
    const body = method === 8 ? deflateRawSync(raw) : raw;
    const size = spec.size ?? raw.length;
    const crc = spec.crc ?? crc32(new Uint8Array(raw));
    const name = spec.nameBytes ?? Buffer.from(spec.name, 'utf8');
    const localName = spec.localName !== undefined ? Buffer.from(spec.localName, 'utf8') : name;
    const flags = spec.flags ?? 0x800;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(localName.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, localName, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(((spec.madeBy ?? 3) << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    const defaultMode = isDir ? 0o040755 : 0o100644;
    central.writeUInt32LE((spec.external ?? defaultMode << 16) >>> 0, 38);
    central.writeUInt32LE(spec.localOffset ?? offset, 42);
    centrals.push(central, name);
    offset += 30 + localName.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const parts = [...locals, cd];
  if (options.zip64Locator) {
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    parts.push(locator);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(options.diskNumber ?? 0, 4);
  end.writeUInt16LE(options.entries ?? specs.length, 8);
  end.writeUInt16LE(options.entries ?? specs.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  parts.push(end);
  return Buffer.concat(parts);
}

/** A Blob of the archive, with its bytes as the browser would give them. */
export function zipBlob(bytes: Buffer): Blob {
  return new Blob([new Uint8Array(bytes)]);
}
