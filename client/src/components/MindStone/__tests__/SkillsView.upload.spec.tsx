/**
 * The Skills page with a skill's files (MindStone-Agent #403): upload a folder or a zip, review what
 * was read, make a draft, see the gateway's file list before Install and for an installed skill, the
 * gateway's refusals with their path and reason, uninstall, and the advanced-settings 403.
 */
import { MemoryRouter } from 'react-router-dom';
import { DecompressionStream } from 'stream/web';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { buildZip } from 'test/skillZip';
import SkillsView from '../SkillsView';

jest.mock('~/hooks', () => {
  const localize = (key: string, values?: Record<string, string>) =>
    values ? `${key} ${Object.values(values).join(' ')}` : key;
  return { useLocalize: () => localize };
});

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockDelete = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));

jest.mock('../UnlockBanner', () => ({
  __esModule: true,
  default: () => null,
}));

// The pre-check is the real one, except where a test sets it aside to show the gateway still decides.
const mockPrecheck = jest.fn();
jest.mock('../uploadedSkill', () => {
  const actual = jest.requireActual('../uploadedSkill');
  return { ...actual, precheckSkillFiles: (...args: unknown[]) => mockPrecheck(...args) };
});
const realPrecheck = jest.requireActual('../uploadedSkill').precheckSkillFiles;

const BASE = '/api/mindstone/admin';
const SHA = (char: string) => char.repeat(64);
const MANIFEST = [
  { path: 'references/checklist.md', size: 21, sha256: SHA('a') },
  { path: 'scripts/check.py', size: 8, sha256: SHA('b') },
];
const MARKER = 'FILE-CONTENT-MARKER';
const SKILL_MD =
  '---\nname: receipts\ndescription: Checks receipts\n---\n# Receipts\n\nUse the checklist.';

const LIST = [
  {
    id: 'weekly-report',
    label: 'Weekly report',
    description: 'Writes the report',
    source: 'installed',
    inPrompt: true,
    fileCount: 2,
    fileBytes: 29,
  },
  { id: 'notes', label: 'Notes', description: 'Takes notes', source: 'installed', inPrompt: true },
];

type Detail = Record<string, unknown>;
function gateway({
  advanced = true,
  skills = LIST as Array<Record<string, unknown>>,
  details = {} as Record<string, Detail>,
} = {}) {
  mockGet.mockImplementation((url: string) => {
    if (url === `${BASE}/skills`) return Promise.resolve({ skills });
    if (url === `${BASE}/permissions`)
      return Promise.resolve({ permissions: { advancedSettings: advanced } });
    const detail = details[url.slice(`${BASE}/skills/`.length)];
    if (detail) return Promise.resolve({ skill: detail });
    return Promise.reject(new Error(`unexpected ${url}`));
  });
}

const DRAFT_DETAIL = {
  id: 'receipts',
  label: 'Receipts',
  description: 'Checks receipts',
  source: 'draft',
  skillMarkdown: SKILL_MD,
  files: MANIFEST,
};

function renderPage() {
  render(
    <MemoryRouter>
      <SkillsView />
    </MemoryRouter>,
  );
}

/** A file as a folder picker gives it: its path under the chosen folder. */
function picked(path: string, content: string) {
  const file = new File([content], path.split('/').pop() as string);
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
}

const refusal = (status: number, data: Record<string, unknown>) => ({ response: { status, data } });

async function chooseFolder(files: File[]) {
  const input = await screen.findByTestId('ms-skill-upload-folder');
  fireEvent.change(input, { target: { files } });
  return screen.findByTestId('ms-skill-upload-review');
}

async function chooseZip(bytes: Buffer, name = 'receipts.zip') {
  const input = await screen.findByTestId('ms-skill-upload-zip');
  fireEvent.change(input, { target: { files: [new File([new Uint8Array(bytes)], name)] } });
}

const FOLDER = () => [
  picked('receipts/SKILL.md', SKILL_MD),
  picked('receipts/references/checklist.md', `${MARKER}-checklist`),
  picked('receipts/scripts/check.py', 'print(1)'),
];

beforeAll(() => {
  (globalThis as { DecompressionStream?: unknown }).DecompressionStream = DecompressionStream;
});

beforeEach(() => {
  mockPrecheck.mockImplementation(realPrecheck);
});

afterEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockDelete.mockReset();
});

describe('uploading a skill with files', () => {
  it('says what a folder upload does with links before the folder picker', async () => {
    gateway();
    renderPage();
    const note = await screen.findByTestId('ms-skill-upload-link-note');
    expect(note).toHaveTextContent('com_mindstone_skill_upload_link_note');
    const picker = screen.getByTestId('ms-skill-upload-folder');
    expect(note.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('uploads a folder: the draft request, then the gateway file list with Install (C1, C16)', async () => {
    gateway({ details: { 'receipts?source=draft': DRAFT_DETAIL } });
    mockPost.mockResolvedValueOnce({ skill: { id: 'receipts', source: 'draft', files: MANIFEST } });
    renderPage();
    const review = await chooseFolder(FOLDER());
    // What was read, as text: the id from the SKILL.md header, every path and size.
    expect(within(review).getByDisplayValue('receipts')).toBeInTheDocument();
    expect(within(review).getByDisplayValue('Receipts')).toBeInTheDocument();
    expect(within(review).getByDisplayValue('Checks receipts')).toBeInTheDocument();
    const files = within(review).getByTestId('ms-skill-upload-files');
    expect(files).toHaveTextContent('references/checklist.md');
    expect(files).toHaveTextContent('scripts/check.py');
    expect(document.body.textContent).not.toContain(MARKER);

    fireEvent.click(
      within(review).getByRole('button', { name: 'com_mindstone_skill_upload_create' }),
    );
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    const [url, body] = mockPost.mock.calls[0];
    expect(url).toBe(`${BASE}/skills/drafts`);
    expect(body).toEqual({
      id: 'receipts',
      label: 'Receipts',
      description: 'Checks receipts',
      instructions: SKILL_MD,
      files: [
        {
          path: 'references/checklist.md',
          contentBase64: Buffer.from(`${MARKER}-checklist`).toString('base64'),
        },
        { path: 'scripts/check.py', contentBase64: Buffer.from('print(1)').toString('base64') },
      ],
    });
    // The draft, with the gateway's file list, next to Install.
    const manifest = await screen.findByTestId('ms-skill-manifest');
    expect(manifest).toHaveTextContent('references/checklist.md');
    expect(manifest).toHaveTextContent(SHA('a'));
    expect(manifest).toHaveTextContent('scripts/check.py');
    expect(manifest).toHaveTextContent('com_mindstone_skill_files_draft_note');
    expect(screen.getByRole('button', { name: 'com_mindstone_skill_install' })).toBeEnabled();
    expect(screen.getByRole('status')).toHaveTextContent(
      'com_mindstone_skill_upload_drafted receipts',
    );
    expect(document.body.textContent).not.toContain(MARKER);
  });

  it("uploads a zip in MindStone's layout, and lists the macOS metadata it left out (C2)", async () => {
    gateway({ details: { 'receipts?source=draft': DRAFT_DETAIL } });
    mockPost.mockResolvedValueOnce({ skill: { id: 'receipts', source: 'draft' } });
    renderPage();
    await chooseZip(
      buildZip([
        { name: 'SKILL.md', data: '# Receipts' },
        {
          name: 'skill.json',
          data: JSON.stringify({
            id: 'receipts',
            label: 'Receipts',
            description: 'Checks receipts',
          }),
        },
        { name: 'files/references/checklist.md', data: `${MARKER}-zip` },
        { name: '__MACOSX/._SKILL.md', data: 'meta' },
        { name: 'files/.DS_Store', data: 'meta' },
      ]),
    );
    const review = await screen.findByTestId('ms-skill-upload-review');
    const leftOut = within(review).getByTestId('ms-skill-upload-left-out');
    expect(leftOut).toHaveTextContent('com_mindstone_skill_upload_left_out 2');
    expect(leftOut).toHaveTextContent('__MACOSX/._SKILL.md');
    expect(leftOut).toHaveTextContent('files/.DS_Store');
    fireEvent.click(
      within(review).getByRole('button', { name: 'com_mindstone_skill_upload_create' }),
    );
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    expect(mockPost.mock.calls[0][1].files).toEqual([
      {
        path: 'references/checklist.md',
        contentBase64: Buffer.from(`${MARKER}-zip`).toString('base64'),
      },
    ]);
    await screen.findByTestId('ms-skill-manifest');
    expect(document.body.textContent).not.toContain(MARKER);
  });

  it('offers to replace a draft that exists, and sends force only then (C3)', async () => {
    gateway({ details: { 'receipts?source=draft': DRAFT_DETAIL } });
    mockPost
      .mockRejectedValueOnce(refusal(409, { ok: false, error: 'draft "receipts" already exists' }))
      .mockResolvedValueOnce({ skill: { id: 'receipts', source: 'draft' } });
    renderPage();
    const review = await chooseFolder(FOLDER());
    fireEvent.click(
      within(review).getByRole('button', { name: 'com_mindstone_skill_upload_create' }),
    );
    expect(await within(review).findByText('draft "receipts" already exists')).toBeInTheDocument();
    expect(mockPost.mock.calls[0][1].force).toBeUndefined();
    fireEvent.click(
      within(review).getByRole('button', { name: 'com_mindstone_skill_upload_replace' }),
    );
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
    expect(mockPost.mock.calls[1][1].force).toBe(true);
    await screen.findByTestId('ms-skill-manifest');
  });

  it("shows the gateway's refusal with its path and reason when the Console's pre-check is set aside (C7)", async () => {
    gateway();
    // The pre-check would refuse this hidden name; set aside, the request goes and the gateway refuses it.
    mockPrecheck.mockImplementation(() => []);
    mockPost.mockRejectedValueOnce(
      refusal(400, {
        ok: false,
        code: 'invalid_files',
        path: 'references/.hidden.md',
        error: 'the path "references/.hidden.md" has a part that isn\'t allowed',
      }),
    );
    renderPage();
    const review = await chooseFolder([
      picked('receipts/SKILL.md', SKILL_MD),
      picked('receipts/references/.hidden.md', 'x'),
    ]);
    fireEvent.click(
      within(review).getByRole('button', { name: 'com_mindstone_skill_upload_create' }),
    );
    const shown = await within(review).findByTestId('ms-skill-upload-refusal');
    expect(shown).toHaveTextContent(
      'com_mindstone_skill_upload_refused_path references/.hidden.md',
    );
    expect(shown).toHaveTextContent(
      'com_mindstone_skill_upload_refused_reason the path "references/.hidden.md" has a part that isn\'t allowed',
    );
    expect(mockPost.mock.calls[0][1].files.map((file: { path: string }) => file.path)).toEqual([
      'references/.hidden.md',
    ]);
  });

  it('with the real pre-check, a name it lets through and the gateway refuses is shown the same way', async () => {
    gateway();
    mockPost.mockRejectedValueOnce(
      refusal(400, {
        ok: false,
        code: 'invalid_files',
        path: 'scripts/-rf',
        error: 'the path "scripts/-rf" has a part that isn\'t allowed',
      }),
    );
    renderPage();
    const review = await chooseFolder([
      picked('r/SKILL.md', SKILL_MD),
      picked('r/scripts/-rf', 'x'),
    ]);
    expect(within(review).queryByTestId('ms-skill-upload-problems')).toBeNull();
    fireEvent.click(
      within(review).getByRole('button', { name: 'com_mindstone_skill_upload_create' }),
    );
    const shown = await within(review).findByTestId('ms-skill-upload-refusal');
    expect(shown).toHaveTextContent('scripts/-rf');
    expect(shown).toHaveTextContent("has a part that isn't allowed");
  });

  it('holds back a draft the pre-check refuses, naming the path', async () => {
    gateway();
    renderPage();
    const review = await chooseFolder([
      picked('r/SKILL.md', SKILL_MD),
      picked('r/.git/config', 'x'),
    ]);
    expect(within(review).getByTestId('ms-skill-upload-problems')).toHaveTextContent(
      'com_mindstone_skill_upload_problem_path_hidden .git/config',
    );
    expect(
      within(review).getByRole('button', { name: 'com_mindstone_skill_upload_create' }),
    ).toBeDisabled();
  });

  it('shows a zip refused while reading, with the entry, and sends nothing', async () => {
    gateway();
    renderPage();
    await chooseZip(
      buildZip([
        { name: 'SKILL.md', data: '# S' },
        { name: 'references/key', data: '../x', method: 0, external: (0o120777 << 16) >>> 0 },
      ]),
    );
    expect(await screen.findByTestId('ms-skill-upload-read-problem')).toHaveTextContent(
      'com_mindstone_skill_upload_problem_entry_link references/key',
    );
    expect(screen.queryByTestId('ms-skill-upload-review')).toBeNull();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('shows a 413 on the draft in plain words (C8)', async () => {
    gateway();
    mockPost.mockRejectedValueOnce(
      refusal(413, {
        ok: false,
        code: 'request_too_large',
        error: 'This skill is too large to send',
      }),
    );
    renderPage();
    const review = await chooseFolder(FOLDER());
    fireEvent.click(
      within(review).getByRole('button', { name: 'com_mindstone_skill_upload_create' }),
    );
    const shown = await within(review).findByTestId('ms-skill-upload-refusal');
    expect(shown).toHaveTextContent('com_mindstone_skill_upload_refused');
    expect(shown).toHaveTextContent('This skill is too large to send');
  });

  it('has only plain text fields in the review, no JSON to edit (C14)', async () => {
    gateway();
    renderPage();
    const review = await chooseFolder(FOLDER());
    expect(review.querySelectorAll('textarea')).toHaveLength(0);
    const inputs = Array.from(review.querySelectorAll('input'));
    expect(inputs).toHaveLength(3);
    for (const input of inputs) expect(input.type).toBe('text');
    expect(review.textContent).not.toContain('{');
  });

  it('shows a zip entry name as text, never as HTML (C15)', async () => {
    gateway();
    renderPage();
    const name = 'references/<img src=x onerror=alert(1)>.md';
    await chooseZip(
      buildZip([
        { name: 'SKILL.md', data: '# S\n' },
        { name, data: 'x' },
      ]),
    );
    const review = await screen.findByTestId('ms-skill-upload-review');
    expect(within(review).getByTestId('ms-skill-upload-files')).toHaveTextContent(name);
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('a skill with files on the Skills page', () => {
  it('shows an installed skill its file list, and its row the file count (C10)', async () => {
    gateway({
      details: {
        'weekly-report?source=installed': {
          id: 'weekly-report',
          label: 'Weekly report',
          source: 'installed',
          skillMarkdown: '# Weekly',
          files: MANIFEST,
        },
      },
    });
    renderPage();
    expect(await screen.findByTestId('ms-skill-files-installed-weekly-report')).toHaveTextContent(
      'com_mindstone_skill_files_count 2 29',
    );
    expect(screen.queryByTestId('ms-skill-files-installed-notes')).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'com_mindstone_skill_view_named Weekly report' }),
    );
    const manifest = await screen.findByTestId('ms-skill-manifest');
    expect(manifest).toHaveTextContent('com_mindstone_skill_files_heading 2 29');
    expect(manifest).toHaveTextContent('scripts/check.py');
    expect(manifest).toHaveTextContent(SHA('b'));
    expect(manifest).not.toHaveTextContent('com_mindstone_skill_files_draft_note');
  });

  it("shows the gateway's manifest paths as text, never as HTML", async () => {
    const path = 'references/<img src=x onerror=alert(1)>.md';
    gateway({
      skills: [...LIST, { id: 'receipts', label: 'Receipts', source: 'draft' }],
      details: {
        'receipts?source=draft': {
          ...DRAFT_DETAIL,
          files: [{ path, size: 1, sha256: SHA('c') }],
        },
      },
    });
    renderPage();
    fireEvent.click(
      await screen.findByRole('button', { name: 'com_mindstone_skill_view_named Receipts' }),
    );
    const manifest = await screen.findByTestId('ms-skill-manifest');
    const cell = within(manifest).getByText(path);
    expect(cell.textContent).toBe(path);
    expect(document.querySelector('img')).toBeNull();
  });

  it("shows an existing draft's file list before Install (C11)", async () => {
    gateway({
      skills: [
        ...LIST,
        { id: 'receipts', label: 'Receipts', source: 'draft', fileCount: 2, fileBytes: 29 },
      ],
      details: { 'receipts?source=draft': DRAFT_DETAIL },
    });
    renderPage();
    fireEvent.click(
      await screen.findByRole('button', { name: 'com_mindstone_skill_view_named Receipts' }),
    );
    const manifest = await screen.findByTestId('ms-skill-manifest');
    expect(manifest).toHaveTextContent('references/checklist.md');
    expect(manifest).toHaveTextContent('com_mindstone_skill_files_draft_note');
  });

  it('shows an install refused for its files with the path and reason (C8)', async () => {
    gateway({
      skills: [...LIST, { id: 'receipts', label: 'Receipts', source: 'draft' }],
      details: { 'receipts?source=draft': DRAFT_DETAIL },
    });
    mockPost.mockRejectedValueOnce(
      refusal(422, {
        ok: false,
        code: 'invalid_files',
        path: 'scripts/check.py',
        error: 'the file "scripts/check.py" changed after it was checked',
      }),
    );
    renderPage();
    fireEvent.click(
      await screen.findByRole('button', { name: 'com_mindstone_skill_view_named Receipts' }),
    );
    await screen.findByTestId('ms-skill-manifest');
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_install' }));
    const shown = await screen.findByTestId('ms-skill-install-refusal');
    expect(shown).toHaveTextContent('com_mindstone_skill_upload_refused_path scripts/check.py');
    expect(shown).toHaveTextContent('changed after it was checked');
    expect(screen.getByRole('status')).toHaveTextContent(
      'com_mindstone_skill_install_files_refused receipts',
    );
  });

  it('says on uninstall that the files go too, and uses the gateway route (C12)', async () => {
    gateway();
    mockDelete.mockResolvedValueOnce({ ok: true, id: 'weekly-report' });
    renderPage();
    fireEvent.click(
      await screen.findByRole('button', {
        name: 'com_mindstone_skill_uninstall_named Weekly report',
      }),
    );
    const confirm = screen.getByRole('group', {
      name: 'com_mindstone_skill_uninstall_named Weekly report',
    });
    expect(confirm).toHaveTextContent('com_mindstone_skill_uninstall_files 2');
    fireEvent.click(
      within(confirm).getByRole('button', {
        name: 'com_mindstone_skill_uninstall_confirm_named Weekly report',
      }),
    );
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith(`${BASE}/skills/weekly-report`));
    // A skill without files says nothing about files.
    fireEvent.click(
      await screen.findByRole('button', { name: 'com_mindstone_skill_uninstall_named Notes' }),
    );
    expect(
      screen.getByRole('group', { name: 'com_mindstone_skill_uninstall_named Notes' }),
    ).not.toHaveTextContent('com_mindstone_skill_uninstall_files');
  });

  it('keeps Install off without advanced settings, and shows a 403 plainly (C13)', async () => {
    gateway({
      advanced: false,
      skills: [...LIST, { id: 'receipts', label: 'Receipts', source: 'draft' }],
      details: { 'receipts?source=draft': DRAFT_DETAIL },
    });
    renderPage();
    fireEvent.click(
      await screen.findByRole('button', { name: 'com_mindstone_skill_view_named Receipts' }),
    );
    await screen.findByTestId('ms-skill-manifest');
    expect(screen.getByRole('button', { name: 'com_mindstone_skill_install' })).toBeDisabled();
  });

  it.each([
    [
      'in the gateway words',
      { ok: false, error: 'installing a skill needs the advanced-settings permission' },
      'installing a skill needs the advanced-settings permission',
    ],
    [
      'in the page words when the gateway gave none',
      {},
      'com_mindstone_skill_install_needs_advanced',
    ],
  ])(
    'shows a 403 on install %s, and reads the permission again (C13)',
    async (_name, data, text) => {
      gateway({
        skills: [...LIST, { id: 'receipts', label: 'Receipts', source: 'draft' }],
        details: { 'receipts?source=draft': DRAFT_DETAIL },
      });
      mockPost.mockRejectedValueOnce(refusal(403, data));
      renderPage();
      fireEvent.click(
        await screen.findByRole('button', { name: 'com_mindstone_skill_view_named Receipts' }),
      );
      await screen.findByTestId('ms-skill-manifest');
      const reads = () =>
        mockGet.mock.calls.filter(([url]) => url === `${BASE}/permissions`).length;
      const before = reads();
      fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_install' }));
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(text));
      await waitFor(() => expect(reads()).toBe(before + 1));
    },
  );
});
