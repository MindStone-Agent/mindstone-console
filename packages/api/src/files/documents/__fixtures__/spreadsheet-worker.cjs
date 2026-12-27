const operation = process.argv[2];
if (operation === 'stall') {
  // A synchronous parser stall must be interruptible without blocking API timers.
  for (;;) {
    /* deliberate child-only stall */
  }
}
if (operation === 'crash') throw new Error('PRIVATE-PARSER-DETAIL /private/upload.xlsx');
if (operation === 'exit') process.exit(0);

/* Replies that are not an object, which the real worker never sends. */
const shapeless = { 'reply-null': null, 'reply-number': 42, 'reply-string': 'not an object' };

if (Object.prototype.hasOwnProperty.call(shapeless, operation)) {
  process.send(shapeless[operation], () => process.disconnect());
} else if (operation.startsWith('descendant:')) {
  /* Starts a process that holds this one's IPC channel, records its pid in the row's directory,
   * then stalls until the parent's deadline. The holder leaves when the channel closes, or after
   * 10 s at the latest. */
  const directory = operation.slice('descendant:'.length);
  const { spawn } = require('node:child_process');
  const holder = spawn(
    process.execPath,
    [
      '-e',
      "process.on('disconnect', () => process.exit(0)); setTimeout(() => process.exit(0), 10000);",
      'spreadsheet-descendant-holder',
    ],
    {
      cwd: directory,
      env: { NODE_CHANNEL_FD: '3', NODE_CHANNEL_SERIALIZATION_MODE: 'advanced' },
      stdio: ['ignore', 'ignore', 'ignore', 3],
    },
  );
  require('node:fs').writeFileSync(
    require('node:path').join(directory, 'descendant.pid'),
    String(holder.pid),
  );
  for (;;) {
    /* deliberate child-only stall, with the holder alive */
  }
} else if (operation === 'stdio') {
  process.stdout.write('spreadsheet reader stdout\n', () => {
    process.stderr.write('spreadsheet reader stderr\n', () => {
      process.send({ ok: true, text: 'wrote' }, () => process.disconnect());
    });
  });
} else if (operation === 'allocate') {
  // At most 192 MiB if the ceiling regresses; the correct child aborts earlier.
  const retained = [];
  for (let i = 0; i < 6; i++) retained.push(new Array(4 * 1024 * 1024).fill(i));
  process.send({ ok: true, text: String(retained.length) }, () => process.disconnect());
} else {
  let text = 'recovered';
  if (operation === 'heap') {
    text = String(require('node:v8').getHeapStatistics().heap_size_limit / 1024 / 1024);
  }
  if (operation === 'environment') text = Object.keys(process.env).join(' ');
  if (operation === 'canary') text = process.env.SPREADSHEET_CANARY ?? '';
  if (operation === 'cwd') {
    text = JSON.stringify({ cwd: process.cwd(), entries: require('node:fs').readdirSync('.') });
  }
  // Replies at and just over the output bound, which the real worker's estimate never sends.
  if (operation === 'output-at') text = 'x'.repeat(8 * 1024 * 1024);
  if (operation === 'output-over') text = 'x'.repeat(8 * 1024 * 1024 + 1);
  if (operation === 'output-over-utf8') text = 'é'.repeat(4 * 1024 * 1024 + 1);
  process.send({ ok: true, text }, () => process.disconnect());
}
