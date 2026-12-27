/**
 * Runs the spreadsheet parser from its TypeScript source in a process of its own, so a row can read
 * everything this process writes to its stdout and stderr. argv: the worker path, then the file
 * path handed to it. The result goes back over IPC.
 */
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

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

const { createSpreadsheetParser } = require(path.join(__dirname, '..', 'spreadsheet.ts'));
const [workerPath, filePath] = process.argv.slice(2);

createSpreadsheetParser(workerPath)(filePath).then(
  (text) => process.send({ text }, () => process.disconnect()),
  (error) => process.send({ error: error.message }, () => process.disconnect()),
);
