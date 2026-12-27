import { Socket } from 'node:net';
import { read, utils, SSF } from 'xlsx';
import { readFile, stat } from 'node:fs/promises';
import { workbookToText, SPREADSHEET_LIMITS, SpreadsheetLimitError } from './workbook';
import { encodeReply } from './reply-frame';
import { assertSafeZipSize, ZipBombError } from './zipSafety';
import type { SpreadsheetReply } from './reply-frame';

/** Writes the one reply frame to the pipe at fd 3; the process then has nothing left to do. */
function send(reply: SpreadsheetReply): void {
  const channel = new Socket({ fd: 3, readable: false, writable: true });
  channel.on('error', () => process.exit(1));
  channel.end(encodeReply(reply));
}

async function run(filePath: string): Promise<void> {
  let reply: SpreadsheetReply;
  try {
    if ((await stat(filePath)).size > SPREADSHEET_LIMITS.inputBytes) {
      throw new SpreadsheetLimitError();
    }
    const data = await readFile(filePath);
    if (data.length > SPREADSHEET_LIMITS.inputBytes) throw new SpreadsheetLimitError();
    let preserveDisplayText = false;
    if (data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b) {
      await assertSafeZipSize(data, {
        name: 'spreadsheet',
        onEntry: (name) => {
          // Same format markers SheetJS uses to select the OpenDocument parser.
          const marker = name
            .replace(/^Root Entry[\\/]/, '')
            .replace(/\\/g, '/')
            .toLowerCase();
          if (marker === 'meta-inf/manifest.xml' || marker === 'objectdata.xml') {
            preserveDisplayText = true;
          }
        },
      });
    } else {
      preserveDisplayText = data.includes(
        Buffer.from(
          'urn:oasis:names:tc:opendocument:xmlns:office:1.0',
          data[0] === 0xff && data[1] === 0xfe ? 'utf16le' : 'utf8',
        ),
      );
    }
    // ODS stores display text in XML. Excel formatting stays deferred and budgeted.
    const workbook = read(data, {
      type: 'buffer',
      cellText: preserveDisplayText,
      cellNF: true,
      cellHTML: false,
      dense: false,
    });
    reply = { ok: true, text: workbookToText(workbook, utils, SSF.format) };
  } catch (error) {
    reply = {
      ok: false,
      limited: error instanceof SpreadsheetLimitError || error instanceof ZipBombError,
    };
  }
  send(reply);
}

void run(process.argv[2]);
