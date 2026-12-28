/**
 * Users' agents on Settings (UsersAgentsCard.tsx, console #387): the state and the limit from GET users-agents; the
 * controls only with advanced settings; turning on or off lists what changes and sends nothing until confirmed; the
 * migration line, the restart and the wait for a new process, then the doctor from that process only; refusals in
 * their own words; the limit form's rule; the count of people over a lower limit; a refused restart and a gateway
 * that isn't back in time. scripts/mindstone-users-agents-switch-mutation.mjs breaks each rule and checks the row
 * named for it fails.
 */
import { join } from 'path';
import { readFileSync } from 'fs';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import UsersAgentsCard, { capOf, doctorLinesOf } from '../UsersAgentsCard';
import english from '~/locales/en/translation.json';

/** Stable, as the real useLocalize is (a useCallback): a new function each render would re-run every load. */
const mockLocalize = (key: string, values?: Record<string, string>) =>
  values ? `${key} ${Object.values(values).join(' ')}` : key;
jest.mock('~/hooks', () => ({
  useLocalize: () => mockLocalize,
}));

type Json = Record<string, unknown>;
/** An answer the mock gives, or a refusal it throws (as the request helper does). */
type Step = Json | { refuse: { status: number; data: Json } };

const BASE = '/api/mindstone/admin';
const ETAG = '"0123456789abcdef0123456789abcdef"';
const OLD = 'old-boot';
const NEW = 'new-boot';
const FAST = { pollMs: 0, deadlineMs: 2000 };

let usersAgents: Json;
let statuses: Step[];
let doctors: Step[];
let putAnswer: Step;
let postAnswer: Step;

/** The next step of a list (the last one repeats), answered or thrown. */
function take(list: Step[]) {
  const step = list.length > 1 ? list.shift() : list[0];
  if (step && 'refuse' in step) throw { response: step.refuse };
  return step;
}
const mockGet = jest.fn(async (url: string) => {
  if (url === `${BASE}/users-agents`) return usersAgents;
  if (url === `${BASE}/status`) return take(statuses);
  if (url === `${BASE}/doctor`) return take(doctors);
  throw new Error(`unexpected GET ${url}`);
});
const mockPut = jest.fn(async (_url: string, _body: Json) => take([putAnswer]));
const mockPost = jest.fn(async (_url: string, _body: Json) => take([postAnswer]));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (url: string) => mockGet(url),
    put: (url: string, body: Json) => mockPut(url, body),
    post: (url: string, body: Json) => mockPost(url, body),
  },
}));

const state = (over: Json = {}): Json => ({
  ok: true,
  enabled: false,
  maxAgentsPerUser: 5,
  maxAgentsPerUserLimit: 1000,
  consoleKeyIds: ['b2ee710a91474709'],
  migration: { state: 'absent' },
  bootId: OLD,
  etag: ETAG,
  ...over,
});
const TURNED_ON = {
  ok: true,
  enabled: true,
  maxAgentsPerUser: 5,
  actions: ['turned_on'],
  restartRequired: true,
  bootId: OLD,
  migration: { version: 1, steps: ['defaultStore', 'approvalsOwner'] },
  overCapOwners: 0,
};
const TURNED_OFF = { ...TURNED_ON, enabled: false, actions: ['turned_off'], migration: null };
const doctor = (bootId: string, checks: Json[]) => ({
  ok: true,
  bootId,
  report: { ok: true, checks, summary: { pass: 49, warn: 2, fail: 0, info: 13 } },
});
const refusal = (status: number, data: Json): Step => ({ refuse: { status, data } });

beforeEach(() => {
  usersAgents = state();
  statuses = [{ ok: true, bootId: NEW }];
  doctors = [doctor(NEW, [])];
  putAnswer = TURNED_ON;
  postAnswer = { ok: true, restarting: true, supervisor: 'systemd', bootId: OLD };
  mockGet.mockClear();
  mockPut.mockClear();
  mockPost.mockClear();
});

const reads = (url: string) => mockGet.mock.calls.filter(([called]) => called === url).length;
const failure = () => screen.getByTestId('ms-users-agents-failure');
const result = () => screen.getByTestId('ms-users-agents-result');

async function openCard(advanced: boolean | undefined = true) {
  render(<UsersAgentsCard advanced={advanced} timing={FAST} />);
  await screen.findByTestId('ms-users-agents-state');
}

/** Turn on or off, then Confirm. */
async function switchAndConfirm() {
  fireEvent.click(await screen.findByTestId('ms-users-agents-switch'));
  fireEvent.click(screen.getByTestId('ms-users-agents-confirm-button'));
}

it('every key it uses is in the English translations', () => {
  const source = readFileSync(join(__dirname, '../UsersAgentsCard.tsx'), 'utf8');
  for (const key of new Set(source.match(/com_mindstone_[a-z0-9_]+/g)))
    expect(english).toHaveProperty(key);
});

it("UA-C1 shows on or off and the limit from the gateway's answer", async () => {
  await openCard();
  expect(screen.getByTestId('ms-users-agents-state')).toHaveTextContent(
    'com_mindstone_ua_state_off com_mindstone_ua_cap_line 5',
  );
  expect(reads(`${BASE}/users-agents`)).toBe(1);
});

it('UA-C1 shows On with its own limit', async () => {
  usersAgents = state({ enabled: true, maxAgentsPerUser: 12 });
  await openCard();
  expect(screen.getByTestId('ms-users-agents-state')).toHaveTextContent(
    'com_mindstone_ua_state_on com_mindstone_ua_cap_line 12',
  );
});

it('UA-C2 without advanced settings (off or unknown) there is no switch and no limit field; with them, both', async () => {
  const { unmount } = render(<UsersAgentsCard advanced={false} timing={FAST} />);
  await screen.findByTestId('ms-users-agents-state');
  expect(screen.queryByTestId('ms-users-agents-switch')).toBeNull();
  expect(screen.queryByTestId('ms-users-agents-cap')).toBeNull();
  // The way to turn advanced settings on, in place.
  expect(screen.getByTestId('ms-users-agents-locked')).toHaveTextContent('com_mindstone_ua_locked');
  fireEvent.click(screen.getByTestId('ms-users-agents-unlock'));
  expect(screen.getByTestId('ms-users-agents-unlock-form')).toBeInTheDocument();
  unmount();

  const unknown = render(<UsersAgentsCard timing={FAST} />);
  await screen.findByTestId('ms-users-agents-state');
  expect(screen.queryByTestId('ms-users-agents-switch')).toBeNull();
  expect(screen.queryByTestId('ms-users-agents-cap')).toBeNull();
  unknown.unmount();

  await openCard(true);
  expect(screen.getByTestId('ms-users-agents-switch')).toHaveTextContent(
    'com_mindstone_ua_turn_on',
  );
  expect(screen.getByTestId('ms-users-agents-cap')).toHaveValue('5');
  expect(screen.queryByTestId('ms-users-agents-locked')).toBeNull();
});

it("UA-C3 turning on first lists what changes, the Console's signing key among it, and sends nothing until Confirm", async () => {
  await openCard();
  fireEvent.click(screen.getByTestId('ms-users-agents-switch'));
  expect(mockPut).not.toHaveBeenCalled();
  const panel = screen.queryByTestId('ms-users-agents-confirm');
  expect(panel).not.toBeNull();
  for (const key of [
    'com_mindstone_ua_on_title',
    'com_mindstone_ua_on_signing',
    'com_mindstone_ua_on_own',
    'com_mindstone_ua_on_nothing_moved',
    'com_mindstone_ua_on_restart',
  ])
    expect(panel).toHaveTextContent(key);
  expect(english.com_mindstone_ua_on_signing).toBe(
    "Every request the Console sends for a person must carry the Console's signature, and the Console's signing key is required.",
  );
  expect(mockPut).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('com_mindstone_cancel'));
  expect(screen.queryByTestId('ms-users-agents-confirm')).toBeNull();
  expect(mockPut).not.toHaveBeenCalled();
  expect(mockPost).not.toHaveBeenCalled();
});

it('UA-C4 turning on: the migration line, the restart, the wait for a new bootId, then the doctor from the new process only', async () => {
  statuses = [
    { ok: true, bootId: OLD },
    refusal(502, { ok: false, code: 'identity_signature_before_restart', error: 'early' }),
    { ok: true, bootId: NEW, multiUser: { enabled: true, migrationVersion: 1 } },
  ];
  doctors = [
    doctor(OLD, [{ id: 'multiUser.identity', severity: 'fail', title: 'OLD-REPORT' }]),
    doctor(NEW, [
      {
        id: 'identity.consoleKey',
        severity: 'pass',
        title: 'Signed identity is enforced with 1 Console key',
      },
      { id: 'multiUser.identity', severity: 'pass', title: 'NEW-IDENTITY' },
      { id: 'memory.embedder', severity: 'warn', title: 'NOT-A-USERS-AGENTS-LINE' },
    ]),
  ];
  await openCard();
  usersAgents = state({ enabled: true });
  await switchAndConfirm();
  await waitFor(() => expect(screen.queryByTestId('ms-users-agents-doctor')).not.toBeNull());
  const report = screen.getByTestId('ms-users-agents-doctor');
  expect(report).not.toHaveTextContent('OLD-REPORT');
  expect(report).toHaveTextContent('com_mindstone_ua_doctor_title 49 2 0');
  expect(screen.getByTestId('ms-users-agents-doctor-multiUser.identity')).toHaveTextContent(
    'com_mindstone_ua_doctor_pass: NEW-IDENTITY',
  );
  expect(screen.getByTestId('ms-users-agents-doctor-identity.consoleKey')).toHaveTextContent(
    'com_mindstone_ua_doctor_pass: Signed identity is enforced with 1 Console key',
  );
  expect(report).not.toHaveTextContent('NOT-A-USERS-AGENTS-LINE');
  expect(screen.queryAllByTestId('ms-users-agents-line').map((line) => line.textContent)).toEqual([
    'com_mindstone_ua_migration 1 defaultStore, approvalsOwner',
    'com_mindstone_ua_restarting',
    'com_mindstone_ua_back_on',
  ]);
  expect(mockPut).toHaveBeenCalledWith(`${BASE}/users-agents?ifMatch=${encodeURIComponent(ETAG)}`, {
    enabled: true,
  });
  expect(mockPost).toHaveBeenCalledWith(`${BASE}/restart`, {});
  expect(mockPut.mock.invocationCallOrder[0]).toBeLessThan(mockPost.mock.invocationCallOrder[0]);
  expect(reads(`${BASE}/status`)).toBe(3);
  expect(reads(`${BASE}/doctor`)).toBe(2);
  // Read again at the end: the gateway's own state.
  await waitFor(() =>
    expect(screen.getByTestId('ms-users-agents-state')).toHaveTextContent(
      'com_mindstone_ua_state_on',
    ),
  );
  expect(failure().textContent).toBe('');
});

it('UA-C5 each refusal is shown in its own words, with no restart, and the card reads the gateway again', async () => {
  const refusals: Array<[number, Json]> = [
    [
      409,
      {
        ok: false,
        code: 'console_key_missing',
        error:
          "Users' agents need the Console's signing key, and this gateway has none. On the Docker stack, run the installer again with a Console release that signs; it sets up the key. On a native install, follow step B5.7 in the README. Nothing was changed.",
      },
    ],
    [
      502,
      {
        ok: false,
        code: 'identity_signature_invalid',
        error: "The request's identity signature isn't valid.",
      },
    ],
    [
      409,
      {
        ok: false,
        code: 'reserved_ids',
        error:
          'Some agent ids in the config start with "ua-", which is kept for Users\' agents. Rename them on the gateway host first. Nothing was changed.',
      },
    ],
    [
      403,
      {
        ok: false,
        code: 'advanced',
        error:
          "Turning Users' agents on or off, or changing their limit, needs the advanced-settings permission.",
      },
    ],
  ];
  await openCard();
  for (const [status, data] of refusals) {
    putAnswer = refusal(status, data);
    const before = reads(`${BASE}/users-agents`);
    await switchAndConfirm();
    await waitFor(() => expect(failure().textContent).toBe(data.error));
    await waitFor(() => expect(reads(`${BASE}/users-agents`)).toBe(before + 1));
  }
  expect(mockPost).not.toHaveBeenCalled();
  expect(reads(`${BASE}/status`)).toBe(0);
  expect(screen.getByTestId('ms-users-agents-state')).toHaveTextContent(
    'com_mindstone_ua_state_off',
  );
});

it('UA-C6 turning off: the panel says the data stays on this server, unread; then the PUT, the restart and the same wait', async () => {
  usersAgents = state({ enabled: true });
  putAnswer = TURNED_OFF;
  statuses = [
    { ok: true, bootId: OLD },
    { ok: true, bootId: NEW },
  ];
  await openCard();
  fireEvent.click(screen.getByTestId('ms-users-agents-switch'));
  const panel = screen.getByTestId('ms-users-agents-confirm');
  for (const key of [
    'com_mindstone_ua_off_title',
    'com_mindstone_ua_off_stop',
    'com_mindstone_ua_off_data',
    'com_mindstone_ua_off_keep',
    'com_mindstone_ua_off_signed',
  ])
    expect(panel).toHaveTextContent(key);
  expect(mockPut).not.toHaveBeenCalled();
  usersAgents = state({ enabled: false });
  fireEvent.click(screen.getByTestId('ms-users-agents-confirm-button'));
  await waitFor(() =>
    expect(screen.queryAllByTestId('ms-users-agents-line').map((line) => line.textContent)).toEqual(
      ['com_mindstone_ua_restarting', 'com_mindstone_ua_back_off'],
    ),
  );
  expect(mockPut).toHaveBeenCalledWith(`${BASE}/users-agents?ifMatch=${encodeURIComponent(ETAG)}`, {
    enabled: false,
  });
  expect(mockPost).toHaveBeenCalledWith(`${BASE}/restart`, {});
  expect(reads(`${BASE}/status`)).toBe(2);
  expect(reads(`${BASE}/doctor`)).toBe(0);
});

it('UA-C7 the limit form refuses 0, 1001, 2.5, 1e3, -1, empty and text, and sends 1 and 1000', async () => {
  for (const bad of ['0', '1001', '2.5', '1e3', '-1', '', '   ', 'five', '10000', '0x10'])
    expect([bad, capOf(bad)]).toEqual([bad, null]);
  expect([capOf('1'), capOf('1000'), capOf(' 7 ')]).toEqual([1, 1000, 7]);

  putAnswer = { ...TURNED_ON, actions: ['cap_changed'], restartRequired: false };
  await openCard();
  const field = screen.getByTestId('ms-users-agents-cap');
  const save = screen.getByTestId('ms-users-agents-cap-save');
  for (const bad of ['0', '1001', '2.5', '1e3', '-1', '', 'five']) {
    fireEvent.change(field, { target: { value: bad } });
    expect([bad, (save as HTMLButtonElement).disabled]).toEqual([bad, true]);
    fireEvent.click(save);
  }
  expect(mockPut).not.toHaveBeenCalled();
  for (const good of [1, 1000]) {
    fireEvent.change(field, { target: { value: String(good) } });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() =>
      expect(mockPut).toHaveBeenLastCalledWith(
        `${BASE}/users-agents?ifMatch=${encodeURIComponent(ETAG)}`,
        { maxAgentsPerUser: good },
      ),
    );
  }
  expect(mockPut).toHaveBeenCalledTimes(2);
  expect(mockPost).not.toHaveBeenCalled();
});

it('UA-C8 a lowered limit removes no agents, and the card shows how many people are over it while on', async () => {
  usersAgents = state({ enabled: true });
  putAnswer = {
    ...TURNED_ON,
    maxAgentsPerUser: 1,
    actions: ['cap_changed'],
    restartRequired: false,
    overCapOwners: 1,
  };
  await openCard();
  fireEvent.change(screen.getByTestId('ms-users-agents-cap'), { target: { value: '1' } });
  fireEvent.click(screen.getByTestId('ms-users-agents-cap-save'));
  const saved = await screen.findByTestId('ms-users-agents-cap-result');
  expect(saved).toHaveTextContent('com_mindstone_ua_cap_saved com_mindstone_ua_over_cap 1');
  expect(mockPost).not.toHaveBeenCalled();
});

it('UA-C8 while off, the count of people over the limit is said to come once they are on, not as 0', async () => {
  putAnswer = {
    ...TURNED_OFF,
    maxAgentsPerUser: 1,
    actions: ['cap_changed'],
    restartRequired: false,
    overCapOwners: 0,
  };
  await openCard();
  fireEvent.change(screen.getByTestId('ms-users-agents-cap'), { target: { value: '1' } });
  fireEvent.click(screen.getByTestId('ms-users-agents-cap-save'));
  const saved = await screen.findByTestId('ms-users-agents-cap-result');
  expect(saved).toHaveTextContent('com_mindstone_ua_cap_saved com_mindstone_ua_over_cap_off');
  expect(saved).not.toHaveTextContent('com_mindstone_ua_over_cap 0');
});

it("UA-C8 a refused limit shows the gateway's sentence as sent, as plain text, and nothing restarts", async () => {
  usersAgents = state({ enabled: true });
  const refusals: Array<[number, Json]> = [
    [
      412,
      {
        ok: false,
        code: 'etag',
        error: 'the config changed since you read it; reload and try again',
      },
    ],
    [
      409,
      {
        ok: false,
        code: 'console_key_missing',
        error:
          "Users' agents need the Console's signing key, and this gateway has none. On the Docker stack, run the installer again with a Console release that signs; it sets up the key. On a native install, follow step B5.7 in the README. Nothing was changed.",
      },
    ],
    [
      422,
      {
        ok: false,
        code: 'cap_invalid',
        error: 'multiUser.maxAgentsPerUser must be a whole number from 1 to 1000',
      },
    ],
    // Markup in a sentence stays text.
    [422, { ok: false, code: 'invalid_config', error: 'the change <b>doesn&#39;t</b> validate' }],
  ];
  await openCard();
  const field = screen.getByTestId('ms-users-agents-cap');
  const save = screen.getByTestId('ms-users-agents-cap-save') as HTMLButtonElement;
  for (const [status, data] of refusals) {
    putAnswer = refusal(status, data);
    const puts = mockPut.mock.calls.length;
    fireEvent.change(field, { target: { value: '3' } });
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(mockPut.mock.calls.length).toBe(puts + 1));
    await waitFor(() => expect(failure().textContent).toBe(data.error));
    expect(failure().querySelector('b')).toBeNull();
    expect(screen.queryByTestId('ms-users-agents-cap-result')).toBeNull();
  }
  expect(mockPost).not.toHaveBeenCalled();
});

it('UA-C4 a turn the gateway answers as already done restarts nothing and waits for nothing', async () => {
  putAnswer = { ...TURNED_ON, actions: [], restartRequired: false };
  await openCard();
  await switchAndConfirm();
  await waitFor(() => expect(result()).toHaveTextContent('com_mindstone_ua_no_change_on'));
  expect(mockPost).not.toHaveBeenCalled();
  expect(reads(`${BASE}/status`)).toBe(0);
  expect(reads(`${BASE}/doctor`)).toBe(0);
  expect(result()).not.toHaveTextContent('com_mindstone_ua_restarting');
});

it("UA-C4 an answer with no bootId: the restart is asked for, nothing is waited for, the doctor isn't read, and the card offers a reload", async () => {
  const noBoot: Json = { ...TURNED_ON };
  delete noBoot.bootId;
  putAnswer = noBoot;
  await openCard();
  await switchAndConfirm();
  await waitFor(() => expect(screen.queryByTestId('ms-users-agents-unconfirmed')).not.toBeNull());
  // The sentence is a status line, in the live region, so it is announced.
  expect(result().querySelector('[role="status"]')).toHaveTextContent(
    'com_mindstone_ua_unconfirmed',
  );
  expect(screen.getByTestId('ms-users-agents-reload')).toHaveTextContent('com_mindstone_ua_reload');
  expect(mockPost).toHaveBeenCalledWith(`${BASE}/restart`, {});
  expect(reads(`${BASE}/status`)).toBe(0);
  expect(reads(`${BASE}/doctor`)).toBe(0);
  expect(screen.queryByTestId('ms-users-agents-doctor')).toBeNull();
  expect(result()).not.toHaveTextContent('com_mindstone_ua_back_on');

  // A refused restart with no bootId: its sentence, and no Check again (there is nothing to compare).
  postAnswer = refusal(409, { ok: false, code: 'no_supervisor', error: 'no supervisor' });
  usersAgents = state({ enabled: false });
  await waitFor(() =>
    expect((screen.getByTestId('ms-users-agents-switch') as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  await switchAndConfirm();
  await waitFor(() =>
    expect(failure().textContent).toBe('no supervisor com_mindstone_ua_restart_refused'),
  );
  expect(screen.queryByTestId('ms-users-agents-check-again')).toBeNull();
});

it("UA-C4 an empty bootId counts as none: nothing is waited for and the doctor isn't read", async () => {
  putAnswer = { ...TURNED_ON, bootId: '' };
  statuses = [{ ok: true, bootId: OLD }];
  doctors = [doctor(OLD, [{ id: 'multiUser.identity', severity: 'fail', title: 'OLD-REPORT' }])];
  await openCard();
  await switchAndConfirm();
  await waitFor(() => expect(screen.queryByTestId('ms-users-agents-unconfirmed')).not.toBeNull());
  expect(result().querySelector('[role="status"]')).toHaveTextContent(
    'com_mindstone_ua_unconfirmed',
  );
  expect(mockPost).toHaveBeenCalledWith(`${BASE}/restart`, {});
  expect(reads(`${BASE}/status`)).toBe(0);
  expect(reads(`${BASE}/doctor`)).toBe(0);
  expect(screen.queryByTestId('ms-users-agents-doctor')).toBeNull();
});

it('UA-C9 a refused restart shows its sentence and Check again, which compares the bootId', async () => {
  const sentence =
    "no supervisor is declared for this gateway, so it can't restart itself; restart it on the gateway host";
  postAnswer = refusal(409, { ok: false, code: 'no_supervisor', error: sentence });
  statuses = [{ ok: true, bootId: OLD }];
  await openCard();
  await switchAndConfirm();
  await waitFor(() =>
    expect(failure().textContent).toBe(`${sentence} com_mindstone_ua_restart_refused`),
  );
  expect(reads(`${BASE}/status`)).toBe(0);
  fireEvent.click(screen.getByTestId('ms-users-agents-check-again'));
  await waitFor(() => expect(result()).toHaveTextContent('com_mindstone_ua_not_restarted'));
  statuses = [{ ok: true, bootId: NEW }];
  fireEvent.click(screen.getByTestId('ms-users-agents-check-again'));
  await waitFor(() => expect(result()).toHaveTextContent('com_mindstone_ua_back'));
  expect(screen.queryByTestId('ms-users-agents-check-again')).toBeNull();
});

it('UA-C9 a gateway that is not back in time says so', async () => {
  statuses = [{ ok: true, bootId: OLD }];
  render(<UsersAgentsCard advanced timing={{ pollMs: 0, deadlineMs: 300 }} />);
  await screen.findByTestId('ms-users-agents-state');
  await switchAndConfirm();
  await waitFor(() => expect(failure().textContent).toBe('com_mindstone_rst_not_back'), {
    timeout: 4000,
  });
  expect(reads(`${BASE}/doctor`)).toBe(0);
});

it('keeps only the doctor lines about Users agents, with the summary', () => {
  expect(doctorLinesOf(null)).toBeNull();
  expect(
    doctorLinesOf({
      checks: [
        { id: 'multiUser.agents', severity: 'pass', title: 'a' },
        { id: 'gateway.port', severity: 'pass', title: 'b' },
        { id: 'identity.consoleKey', severity: 'warn', title: 'c' },
        { id: 7, severity: 'pass', title: 'd' },
      ],
      summary: { pass: 3, warn: 1, fail: 0 },
    }),
  ).toEqual({
    summary: { pass: 3, warn: 1, fail: 0 },
    checks: [
      { id: 'multiUser.agents', severity: 'pass', title: 'a' },
      { id: 'identity.consoleKey', severity: 'warn', title: 'c' },
    ],
  });
});
