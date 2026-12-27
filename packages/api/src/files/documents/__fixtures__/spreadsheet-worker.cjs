/**
 * A stand-in for the spreadsheet reader, run by the real server code in the rows: it does what code
 * running inside the reader could do. argv[2] is the operation. Every operation that stays alive
 * leaves on its own after at most 20 s, so nothing it starts outlives a failed row for long.
 */
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MIB = 1024 * 1024;
const OUTPUT_BYTES = 8 * MIB;
const operation = process.argv[2];

/** Leaves after `ms` without blocking the event loop. */
const leaveAfter = (ms) => setTimeout(() => process.exit(0), ms);

/**
 * Raw bytes onto fd 3 when fd 3 is Node's own IPC channel (the earlier design), so the rows also
 * run against that design: written synchronously, waiting while the channel is full, and leaving
 * after 20 s or once the server closes its end.
 */
function ipcChannelWriter() {
  const until = Date.now() + 20_000;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const writeAll = (bytes) => {
    for (let offset = 0; offset < bytes.length; ) {
      if (Date.now() > until) process.exit(0);
      try {
        offset += fs.writeSync(3, bytes, offset);
      } catch (error) {
        if (error.code !== 'EAGAIN') process.exit(0);
        Atomics.wait(pause, 0, 0, 1);
      }
    }
  };
  return {
    write: (bytes, done) => {
      writeAll(bytes);
      if (done) setImmediate(done);
      return true;
    },
    end: (bytes, done) => {
      writeAll(bytes);
      if (done) setImmediate(done);
    },
    once: () => undefined,
  };
}

/**
 * The socket pair at fd 3 (Node's `'pipe'`). A write error means the server closed its end: the
 * reader then leaves.
 */
function pipe() {
  if (process.channel) return ipcChannelWriter();
  const socket = new net.Socket({ fd: 3, readable: false, writable: true });
  socket.on('error', () => process.exit(0));
  return socket;
}

/** A reply header: magic, status (0 text, 1 failed, 2 limited), payload length. */
function header(status, length, magic = 'MSR1') {
  const bytes = Buffer.alloc(9);
  bytes.write(magic, 0, 'latin1');
  bytes[4] = status;
  bytes.writeUInt32BE(length, 5);
  return bytes;
}

function frame(status, payload) {
  return Buffer.concat([header(status, payload.length), payload]);
}

/**
 * Sends one well-formed reply and ends the pipe. A reader started over Node's IPC channel (the
 * earlier design) gets the same reply as a message, so these rows also run against that design.
 */
function reply(text, status = 0) {
  if (process.send) {
    const message = status === 0 ? { ok: true, text } : { ok: false, limited: status === 2 };
    process.send(message, () => process.disconnect());
    return;
  }
  pipe().end(frame(status, status === 0 ? Buffer.from(text, 'utf8') : Buffer.alloc(0)));
}

/** Writes `first`, then `chunk` again and again until the server stops reading. */
function stream(socket, first, chunk) {
  const pump = () => {
    while (socket.write(chunk)) {
      /* keep the pipe full */
    }
    socket.once('drain', pump);
  };
  if (socket.write(first)) pump();
  else socket.once('drain', pump);
}

/**
 * What a descendant runs once its own time is up, just before it exits: it leaves a file in the
 * row's directory, so the row can tell a descendant that left on its own from one that was stopped.
 */
const LEFT_ON_ITS_OWN = "require('node:fs').writeFileSync('left-on-its-own', '');";

/** Starts a process in this reader's group (it does not leave it), recorded in `directory`. */
function groupDescendant(directory, code) {
  const child = spawn(process.execPath, ['-e', code, 'spreadsheet-group-descendant'], {
    cwd: directory,
    env: {},
    stdio: 'ignore',
  });
  fs.writeFileSync(path.join(directory, 'descendant.pid'), String(child.pid));
}

if (operation === 'stall') {
  // A synchronous parser stall must be interruptible without blocking API timers.
  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    /* deliberate child-only stall */
  }
  process.exit(0);
}
if (operation === 'crash') throw new Error('PRIVATE-PARSER-DETAIL /private/upload.xlsx');
if (operation === 'exit') process.exit(0);

if (operation === 'garbage') {
  // 12 bytes that are no reply header: a small length, then bytes that are not serialized data.
  pipe().end(Buffer.from([0, 0, 0, 8, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]));
} else if (operation === 'wrong-magic') {
  // A header with the wrong magic, a length within the bound, and that many bytes of text.
  pipe().end(Buffer.concat([header(0, 5, 'MSR0'), Buffer.from('hello')]));
} else if (operation === 'status-unknown') {
  // An unknown status with no payload, so only the status check can refuse it.
  pipe().end(header(7, 0));
} else if (operation === 'failed-with-text') {
  pipe().end(frame(1, Buffer.from('not a failure')));
} else if (operation === 'limited-with-text') {
  pipe().end(frame(2, Buffer.from('not a limit')));
} else if (operation === 'limited') {
  reply('', 2);
} else if (operation === 'bad-utf8') {
  // A valid header, then bytes that are not UTF-8.
  pipe().end(frame(0, Buffer.from([0x61, 0xc3, 0x28, 0x62])));
} else if (operation === 'half-frame') {
  // Half of a 100-byte frame, then the pipe ends and the reader exits.
  pipe().end(Buffer.concat([header(0, 100), Buffer.alloc(50, 0x61)]), () => process.exit(0));
} else if (operation === 'over-cap') {
  // One byte over the bound, announced and sent.
  pipe().end(frame(0, Buffer.alloc(OUTPUT_BYTES + 1, 0x78)));
} else if (operation === 'flood') {
  // Announces about 2 GiB, then writes 8 MiB at a time until it is stopped.
  stream(pipe(), header(0, 0x7fffffff), Buffer.alloc(OUTPUT_BYTES, 0x78));
  leaveAfter(20_000);
} else if (operation === 'stream-same-write') {
  // A whole 10-byte frame and the start of an endless stream, in one write.
  const junk = Buffer.alloc(64 * 1024, 0x6a);
  stream(pipe(), Buffer.concat([frame(0, Buffer.from('ten bytes!')), junk]), junk);
  leaveAfter(20_000);
} else if (operation === 'stream-later-writes') {
  // A whole 10-byte frame, then an endless stream in later writes.
  const socket = pipe();
  socket.write(frame(0, Buffer.from('ten bytes!')), () => {
    stream(socket, Buffer.alloc(64 * 1024, 0x6a), Buffer.alloc(64 * 1024, 0x6a));
  });
  leaveAfter(20_000);
} else if (operation === 'second-frame-same-write') {
  pipe().end(Buffer.concat([frame(0, Buffer.from('first')), frame(0, Buffer.from('second'))]));
} else if (operation === 'second-frame-later-write') {
  const socket = pipe();
  socket.write(frame(0, Buffer.from('first')), () => socket.end(frame(0, Buffer.from('second'))));
} else if (operation === 'split-header') {
  // A whole frame whose header is written one byte at a time, each write 20 ms after the last.
  const socket = pipe();
  const bytes = frame(0, Buffer.from('split header'));
  let at = 0;
  const next = () => {
    if (at < 9) socket.write(bytes.subarray(at, ++at), () => setTimeout(next, 20));
    else socket.end(bytes.subarray(9));
  };
  next();
} else if (operation === 'answer-and-stay') {
  /* A whole reply, then the reader stays alive, and leaves on its own (exit code 0) after 5 s: well
   * inside the row's time, so a reader the server doesn't stop shows in how it exited. */
  if (process.send) process.send({ ok: true, text: 'answered' });
  else pipe().write(frame(0, Buffer.from('answered')));
  leaveAfter(5_000);
} else if (operation.startsWith('frame-file:')) {
  // The bytes of a file, as they are: a frame the row encoded with the real encoder.
  pipe().end(fs.readFileSync(operation.slice('frame-file:'.length)));
} else if (operation.startsWith('group-descendant:')) {
  // A process in the reader's group, then a whole reply, and the reader stays alive.
  groupDescendant(
    operation.slice('group-descendant:'.length),
    `setTimeout(() => { ${LEFT_ON_ITS_OWN} }, 10000);`,
  );
  reply('answered');
  leaveAfter(20_000);
} else if (operation.startsWith('group-descendant-busy:')) {
  // A process in the reader's group that keeps a core busy; the reader never answers.
  groupDescendant(
    operation.slice('group-descendant-busy:'.length),
    `const until = Date.now() + 10000; while (Date.now() < until) {} ${LEFT_ON_ITS_OWN}`,
  );
  leaveAfter(20_000);
} else if (operation.startsWith('descendant:')) {
  /* Starts a process that leaves this one's group (`detached` calls setsid) and holds the reply
   * pipe, records its pid in the row's directory, then stalls until the parent's deadline. The
   * holder leaves when the pipe closes, or after 10 s at the latest, and then marks that it left
   * on its own. */
  const directory = operation.slice('descendant:'.length);
  const holder = spawn(
    process.execPath,
    [
      '-e',
      [
        "const pipe = new (require('node:net').Socket)({ fd: 3, writable: false });",
        'const leave = () => process.exit(0);',
        "pipe.on('end', leave);",
        "pipe.on('close', leave);",
        "pipe.on('error', leave);",
        'pipe.resume();',
        `setTimeout(() => { ${LEFT_ON_ITS_OWN} leave(); }, 10000);`,
      ].join(' '),
      'spreadsheet-descendant-holder',
    ],
    { cwd: directory, detached: true, env: {}, stdio: ['ignore', 'ignore', 'ignore', 3] },
  );
  fs.writeFileSync(path.join(directory, 'descendant.pid'), String(holder.pid));
  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    /* deliberate child-only stall, with the holder alive */
  }
  process.exit(0);
} else if (operation === 'stdio') {
  process.stdout.write('spreadsheet reader stdout\n', () => {
    process.stderr.write('spreadsheet reader stderr\n', () => reply('wrote'));
  });
} else if (operation === 'allocate') {
  // At most 192 MiB if the ceiling regresses; the correct child aborts earlier.
  const retained = [];
  for (let i = 0; i < 6; i++) retained.push(new Array(4 * 1024 * 1024).fill(i));
  reply(String(retained.length));
} else {
  let text = 'recovered';
  if (operation === 'heap') {
    text = String(require('node:v8').getHeapStatistics().heap_size_limit / 1024 / 1024);
  }
  if (operation === 'environment') text = Object.keys(process.env).join(' ');
  if (operation === 'canary') text = process.env.SPREADSHEET_CANARY ?? '';
  if (operation === 'cwd') {
    text = JSON.stringify({ cwd: process.cwd(), entries: fs.readdirSync('.') });
  }
  // Replies at and just over the text bound, which the real reader never sends.
  if (operation === 'output-at') text = 'x'.repeat(OUTPUT_BYTES);
  if (operation === 'output-at-utf8') text = '﻿x' + 'é'.repeat(OUTPUT_BYTES / 2 - 2);
  if (operation === 'output-over') text = 'x'.repeat(OUTPUT_BYTES + 1);
  if (operation === 'output-over-utf8') text = 'é'.repeat(OUTPUT_BYTES / 2 + 1);
  if (process.send || Buffer.byteLength(text, 'utf8') <= OUTPUT_BYTES) {
    reply(text);
  } else {
    // Over the bound: sent as a frame anyway, which the real reader's encoder never does.
    pipe().end(frame(0, Buffer.from(text, 'utf8')));
  }
}
