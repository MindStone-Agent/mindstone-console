/**
 * Runs the real parseDocument from its TypeScript source in a process of its own, with every file
 * descriptor it may open already in use, so the reader can't be started: there is no descriptor
 * left for the socket pair of its reply. The row starts this under a low `ulimit -n`. argv: the
 * spreadsheet path. Sends back over IPC the answer, anything thrown in this process, and every
 * `error` event a child process emitted with no listener for it (which would otherwise be thrown).
 */
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { ChildProcess } = require('node:child_process');

require.extensions['.ts'] = (module, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  module._compile(outputText, filename);
};

const thrown = [];
const unhandledErrorEvents = [];
process.on('uncaughtException', (error) => thrown.push(String(error)));
process.on('unhandledRejection', (error) => thrown.push(String(error)));
const emit = ChildProcess.prototype.emit;
ChildProcess.prototype.emit = function (event, ...rest) {
  if (event === 'error' && this.listenerCount('error') === 0) {
    unhandledErrorEvents.push(String(rest[0]?.code ?? rest[0]));
    return false;
  }
  return emit.call(this, event, ...rest);
};

const { parseDocument } = require(path.join(__dirname, '..', 'crud.ts'));
const [filePath] = process.argv.slice(2);
const file = {
  path: filePath,
  originalname: 'input.xlsx',
  mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  size: 1,
};

(async () => {
  const held = [];
  try {
    for (;;) held.push(fs.openSync('/dev/null', 'r'));
  } catch {
    /* Every descriptor is in use. */
  }
  let outcome;
  try {
    outcome = { text: (await parseDocument({ file })).text };
  } catch (error) {
    outcome = { error: error.message };
  }
  /* An `error` event is emitted on a later tick than the spawn: let any that is due come first. */
  await new Promise((resolve) => setImmediate(resolve));
  for (const fd of held) fs.closeSync(fd);
  process.send({ outcome, held: held.length, thrown, unhandledErrorEvents }, () =>
    process.disconnect(),
  );
})();
