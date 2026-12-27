import http from 'node:http';
import path from 'node:path';
import { utils, write } from 'xlsx';
import { writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { ServerRequest } from '~/types';
import { parseDocument } from './crud';

/**
 * Shared by the spreadsheet loop row (spreadsheet.loop.spec.ts) and its timing check
 * (spreadsheet.loop.timing.ts, run by `npm run check:spreadsheet-loop`): a sheet, and one HTTP
 * server on loopback, in this process, that serves POST /extract (the real document parser) and
 * GET /ping.
 */

export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** One row of the sheet: 20 columns, text in the even ones and numbers in the odd ones. */
export function sheetRow(r: number): Array<string | number> {
  return Array.from({ length: 20 }, (_, c) => (c % 2 ? r * 20 + c : `v${r}_${c}`.padEnd(8, 'x')));
}

/** Writes an .xlsx of one sheet, "Data", of `rows` rows of 20 columns; returns its path. */
export async function writeSheet(directory: string, rows: number): Promise<string> {
  const workbook = utils.book_new();
  utils.book_append_sheet(
    workbook,
    utils.aoa_to_sheet(Array.from({ length: rows }, (_, r) => sheetRow(r))),
    'Data',
  );
  const filePath = path.join(directory, 'large.xlsx');
  await writeFile(
    filePath,
    write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true }),
  );
  return filePath;
}

/**
 * The server: GET /ping answers "pong"; POST /extract reads `filePath` with the real document
 * parser and answers 200 with `{ length, head }` (the text's length and its first 200 characters),
 * or 500 with the error's message.
 */
export function createDocumentServer(filePath: string): http.Server {
  return http.createServer((req, res) => {
    if (req.url === '/ping') {
      res.end('pong');
      return;
    }
    if (req.url === '/extract') {
      parseDocument({
        file: {
          path: filePath,
          originalname: 'large.xlsx',
          mimetype: XLSX_MIME,
        } as Express.Multer.File,
        req: { config: { spreadsheetParsing: { timeoutMs: 60_000 } } } as Pick<
          ServerRequest,
          'config'
        >,
      }).then(
        (result) =>
          res.end(JSON.stringify({ length: result.text.length, head: result.text.slice(0, 200) })),
        (error: Error) => {
          res.statusCode = 500;
          res.end(error.message);
        },
      );
      return;
    }
    res.statusCode = 404;
    res.end();
  });
}

/**
 * Listens on loopback on the first free port from `first` to `last`; a port in use is never taken
 * from its holder. `first` 0 takes any free port.
 */
export async function listen(server: http.Server, first: number, last = first): Promise<number> {
  for (let port = first; port <= last; port++) {
    const bound = await new Promise<boolean>((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) => {
        server.off('listening', onListening);
        if (error.code === 'EADDRINUSE') resolve(false);
        else reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve(true);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });
    if (bound) return (server.address() as AddressInfo).port;
  }
  throw new Error(`No free port from ${first} to ${last}`);
}

/** Sends one request to the server on loopback; resolves with its status and body. */
export function request(
  port: number,
  method: 'GET' | 'POST',
  requestPath: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: requestPath, agent: false },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}
