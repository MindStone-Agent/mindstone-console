import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import SkillsView, { draftBody } from '../SkillsView';
import english from '~/locales/en/translation.json';
import { fieldsFromSkill } from '../skillDraft';

jest.mock('~/hooks', () => {
  // One function, as the real hook keeps it: a new one each render would reload the page every render.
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

// The banner has its own tests (McpView); here it stands for "the admin unlocked advanced
// settings": its button runs the page's reload, as the real banner does after a grant.
jest.mock('../UnlockBanner', () => ({
  __esModule: true,
  default: ({ onChange }: { onChange?: () => void }) => (
    <button type="button" data-testid="ms-unlock-banner" onClick={() => void onChange?.()} />
  ),
}));

const BASE = '/api/mindstone/admin';
/** A row's first button, its name: it opens the skill. */
async function rowName(testId: string) {
  return within(await screen.findByTestId(testId)).getAllByRole('button')[0];
}
const SKILLS = [
  {
    id: 'weekly-report',
    label: 'Weekly report',
    description: 'Writes the report',
    source: 'installed',
    inPrompt: true,
  },
  {
    id: 'big-one',
    label: 'Big one',
    description: 'Too long',
    source: 'installed',
    inPrompt: false,
    overBudget: true,
  },
  { id: 'triage', label: 'Triage', description: 'Sorts the inbox', source: 'draft' },
  {
    id: 'integration-builder',
    label: 'Integration Builder',
    description: 'Builds integrations',
    source: 'builtin',
  },
  {
    id: 'broken',
    label: 'broken',
    source: 'draft',
    error: 'skills/drafts/broken/skill.json: bad JSON',
  },
];
const DRAFT = {
  id: 'triage',
  label: 'Triage',
  description: 'Sorts the inbox',
  goal: 'An empty inbox',
  whenToUse: ['when mail piles up'],
  outputs: [],
  safetyNotes: ['never delete mail'],
  source: 'draft',
  skillMarkdown: '# Triage\n\nTRIAGE-SKILL-BODY',
};

function gateway(
  advanced: boolean,
  detail: Record<string, unknown> = DRAFT,
  extra: Record<string, unknown> = {},
) {
  mockGet.mockImplementation((url: string) => {
    if (url === `${BASE}/skills`) return Promise.resolve({ skills: SKILLS, ...extra });
    if (url === `${BASE}/permissions`)
      return Promise.resolve({ permissions: { advancedSettings: advanced } });
    if (url.startsWith(`${BASE}/skills/`)) return Promise.resolve({ skill: detail });
    return Promise.reject(new Error(`unexpected ${url}`));
  });
}

function renderPage() {
  render(
    <MemoryRouter>
      <SkillsView />
    </MemoryRouter>,
  );
}

const refusal = (status: number, data: Record<string, unknown>) => ({ response: { status, data } });

describe('MindStone Skill Builder page', () => {
  afterEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
    mockDelete.mockReset();
  });

  it('with skills on demand, an over-budget skill says it can still be loaded (MindStone-Agent #342 item 5)', async () => {
    gateway(false, DRAFT, { loadOnDemand: true });
    renderPage();
    const big = await screen.findByTestId('ms-skill-installed-big-one');
    expect(big).toHaveTextContent('com_mindstone_skill_state_over_budget_on_demand');
    expect(big).not.toHaveTextContent('com_mindstone_skill_state_active');
    expect(screen.getByTestId('ms-skill-installed-weekly-report')).toHaveTextContent(
      'com_mindstone_skill_state_active',
    );
  });

  it('a skill the persona list leaves out is not called loadable, even with skills on demand', async () => {
    // inPrompt false without overBudget: left out by the active persona's list, so skill_load refuses it.
    const skills = SKILLS.map((skill) =>
      skill.id === 'big-one' ? { ...skill, overBudget: undefined } : skill,
    );
    mockGet.mockImplementation((url: string) => {
      if (url === `${BASE}/skills`) return Promise.resolve({ skills, loadOnDemand: true });
      if (url === `${BASE}/permissions`)
        return Promise.resolve({ permissions: { advancedSettings: false } });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    renderPage();
    const big = await screen.findByTestId('ms-skill-installed-big-one');
    expect(big).toHaveTextContent('com_mindstone_skill_state_over_budget');
    expect(big).not.toHaveTextContent('com_mindstone_skill_state_over_budget_on_demand');
  });

  it('lists installed skills as active, drafts as not active, and the built-ins', async () => {
    gateway(false);
    renderPage();
    const installed = await screen.findByTestId('ms-skill-installed-weekly-report');
    expect(installed).toHaveTextContent('com_mindstone_skill_state_active');
    expect(screen.getByTestId('ms-skill-draft-triage')).toHaveTextContent(
      'com_mindstone_skill_state_draft',
    );
    expect(screen.getByTestId('ms-skill-builtin-integration-builder')).toHaveTextContent(
      'com_mindstone_skill_state_builtin',
    );
    // Installed but over the prompt budget is not called Active.
    const big = screen.getByTestId('ms-skill-installed-big-one');
    expect(big).toHaveTextContent('com_mindstone_skill_state_over_budget');
    expect(big).not.toHaveTextContent('com_mindstone_skill_state_active');
    // Without skills on demand, the old wording: it is not the on-demand one.
    expect(big).not.toHaveTextContent('com_mindstone_skill_state_over_budget_on_demand');
    // Two installed, one of them on: the over-budget one isn't counted as on (its row doesn't say On).
    expect(screen.getByText('com_mindstone_skill_installed_list 2 1')).toBeInTheDocument();
    expect(screen.getByText('com_mindstone_skill_draft_list 2')).toBeInTheDocument();
    // A broken skill shows its error and can't be opened.
    const broken = screen.getByTestId('ms-skill-draft-broken');
    expect(broken).toHaveTextContent('bad JSON');
    expect(within(broken).getByRole('button')).toBeDisabled();
    expect(screen.getByText('com_mindstone_skill_need_advanced')).toBeInTheDocument();
    expect(screen.getByTestId('ms-skills-need-advanced')).toHaveTextContent(
      'com_mindstone_skill_need_advanced',
    );
  });

  it('tells a non-admin the page is for admins', async () => {
    mockGet.mockRejectedValue(refusal(403, { message: 'Forbidden' }));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('com_mindstone_admin_only');
  });

  it('opens a draft for review with its SKILL.md; Install needs advanced settings', async () => {
    gateway(false);
    renderPage();
    fireEvent.click(await rowName('ms-skill-draft-triage'));
    expect(await screen.findByText(/TRIAGE-SKILL-BODY/)).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledWith(`${BASE}/skills/triage?source=draft`);
    expect(screen.getByText('An empty inbox')).toBeInTheDocument();
    expect(screen.getByText('never delete mail')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_mindstone_skill_install' })).toBeDisabled();
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('installs a draft, and replaces an installed one only on a second click', async () => {
    gateway(true);
    renderPage();
    fireEvent.click(await rowName('ms-skill-draft-triage'));
    await screen.findByText(/TRIAGE-SKILL-BODY/);
    mockPost.mockRejectedValueOnce(
      refusal(409, {
        error: 'skill "triage" is already installed; send force to replace it',
        code: 'skill_exists',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_install' }));
    expect(await screen.findByRole('status')).toHaveTextContent('already installed');
    expect(mockPost).toHaveBeenLastCalledWith(`${BASE}/skills/triage/install`, {});
    mockPost.mockResolvedValueOnce({ ok: true, skill: { id: 'triage', source: 'installed' } });
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_replace_installed' }));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('com_mindstone_skill_installed triage'),
    );
    expect(mockPost).toHaveBeenLastCalledWith(`${BASE}/skills/triage/install`, { force: true });
    expect(mockGet).toHaveBeenCalledWith(`${BASE}/skills/triage?source=installed`);
  });

  it('shows the gateway refusal when installing without advanced settings', async () => {
    gateway(true);
    renderPage();
    fireEvent.click(await rowName('ms-skill-draft-triage'));
    await screen.findByText(/TRIAGE-SKILL-BODY/);
    mockPost.mockRejectedValueOnce(
      refusal(403, { error: 'installing a skill needs the advanced-settings permission' }),
    );
    const readsBefore = mockGet.mock.calls.filter(([url]) => url === `${BASE}/permissions`).length;
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_install' }));
    expect(await screen.findByRole('status')).toHaveTextContent('advanced-settings permission');
    expect(
      screen.queryByRole('button', { name: 'com_mindstone_skill_replace_installed' }),
    ).toBeNull();
    // Advanced settings may have run out: the page reads them again.
    await waitFor(() =>
      expect(mockGet.mock.calls.filter(([url]) => url === `${BASE}/permissions`).length).toBe(
        readsBefore + 1,
      ),
    );
  });

  it('shows hidden characters in a skill the agent wrote, and wraps its SKILL.md', async () => {
    gateway(true, {
      ...DRAFT,
      label: 'Tri‮age',
      description: 'Sorts​the inbox',
      skillMarkdown: '# Triage\n\nTRIAGE-SKILL-BODY' + ' '.repeat(50) + 'FAR-RIGHT',
    });
    renderPage();
    fireEvent.click(await rowName('ms-skill-draft-triage'));
    const body = await screen.findByText(/TRIAGE-SKILL-BODY/);
    expect(body).toHaveClass('break-words');
    expect(body.textContent).toContain('\\u{00A0}');
    expect(screen.getByText('Tri\\u{202E}age')).toBeInTheDocument();
    expect(screen.getByText('Sorts\\u{200B}the inbox')).toBeInTheDocument();
  });

  it('discards a draft only after confirming', async () => {
    gateway(true);
    renderPage();
    fireEvent.click(await rowName('ms-skill-draft-triage'));
    await screen.findByText(/TRIAGE-SKILL-BODY/);
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_discard' }));
    expect(mockDelete).not.toHaveBeenCalled();
    mockDelete.mockResolvedValueOnce({ ok: true });
    fireEvent.click(
      screen.getByRole('button', { name: 'com_mindstone_skill_confirm_discard_yes' }),
    );
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith(`${BASE}/skills/drafts/triage`));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'com_mindstone_skill_discarded triage',
    );
  });

  describe('uninstalling an installed skill (#117)', () => {
    const UNINSTALL = 'com_mindstone_skill_uninstall';
    /** The confirmation's own button, which names its skill. */
    const CONFIRM = /^com_mindstone_skill_uninstall_confirm_named /;
    /** The list the gateway gives, and a different one after an uninstall. */
    function lists(before: unknown[], after: unknown[] = before) {
      let uninstalled = false;
      mockDelete.mockImplementation(() => {
        uninstalled = true;
        return Promise.resolve({ ok: true });
      });
      mockGet.mockImplementation((url: string) => {
        if (url === `${BASE}/skills`)
          return Promise.resolve({ skills: uninstalled ? after : before });
        if (url === `${BASE}/permissions`)
          return Promise.resolve({ permissions: { advancedSettings: false } });
        return Promise.reject(new Error(`unexpected ${url}`));
      });
    }
    const installed = (id: string, label: string) => ({ id, label, source: 'installed' });
    const listReads = () => mockGet.mock.calls.filter(([url]) => url === `${BASE}/skills`).length;
    /** Clicks the row's Uninstall button and gives back the question the row then asks. */
    async function ask(id: string) {
      const row = await screen.findByTestId(`ms-skill-installed-${id}`);
      fireEvent.click(
        within(row).getByRole('button', { name: /^com_mindstone_skill_uninstall_named / }),
      );
      return within(row).getByRole('group');
    }

    it('offers Uninstall on installed skills only', async () => {
      gateway(false);
      renderPage();
      for (const id of ['weekly-report', 'big-one']) {
        const row = await screen.findByTestId(`ms-skill-installed-${id}`);
        expect(within(row).getByText(UNINSTALL).tagName).toBe('BUTTON');
      }
      expect(
        within(screen.getByTestId('ms-skill-installed-weekly-report')).getByRole('button', {
          name: 'com_mindstone_skill_uninstall_named Weekly report',
        }),
      ).toBeEnabled();
      for (const id of ['ms-skill-draft-triage', 'ms-skill-builtin-integration-builder']) {
        expect(within(screen.getByTestId(id)).queryByText(UNINSTALL)).toBeNull();
      }
      expect(screen.getAllByText(UNINSTALL)).toHaveLength(2);
    });

    it('names the skill on the button that confirms, and not as the row button is named', async () => {
      lists(SKILLS);
      renderPage();
      const rowName = 'com_mindstone_skill_uninstall_named Weekly report';
      const row = await screen.findByTestId('ms-skill-installed-weekly-report');
      expect(within(row).getByRole('button', { name: rowName })).toHaveTextContent(
        /^com_mindstone_skill_uninstall$/,
      );
      const question = await ask('weekly-report');
      const confirm = within(question).getByRole('button', {
        name: 'com_mindstone_skill_uninstall_confirm_named Weekly report',
      });
      // What it is called is what it shows.
      expect(confirm).toHaveTextContent(
        /^com_mindstone_skill_uninstall_confirm_named Weekly report$/,
      );
      expect(confirm).not.toHaveAttribute('aria-label');
      // The row's button is gone, and nothing that can be pressed has its name: a second
      // click meant for it finds no button of that name to confirm with.
      expect(screen.queryByRole('button', { name: rowName })).toBeNull();
      expect(
        within(question).queryByRole('button', { name: /^com_mindstone_skill_uninstall$/ }),
      ).toBeNull();
      // Another row's button keeps its own name.
      expect(
        screen.getByRole('button', { name: 'com_mindstone_skill_uninstall_named Big one' }),
      ).toBeEnabled();
      expect(mockDelete).not.toHaveBeenCalled();
      // In English too the two names differ for one skill, and both name it.
      const named = (key: 'uninstall_named' | 'uninstall_confirm_named') =>
        english[`com_mindstone_skill_${key}`].replace('{{0}}', 'Weekly report');
      expect(named('uninstall_confirm_named')).toContain('Weekly report');
      expect(named('uninstall_named')).toContain('Weekly report');
      expect(named('uninstall_confirm_named')).not.toBe(named('uninstall_named'));
      expect(english.com_mindstone_skill_uninstall_confirm_named).not.toBe(
        english.com_mindstone_skill_uninstall,
      );
    });

    it('shows hidden characters in the name on the button that confirms', async () => {
      // U+202E turns the text after it around: unescaped, the button would read as another skill.
      lists([installed('reversed', 'Tri\u202Eage'), installed('weekly-report', 'Weekly report')]);
      renderPage();
      const question = await ask('reversed');
      const confirm = within(question).getByRole('button', {
        name: 'com_mindstone_skill_uninstall_confirm_named Tri\\u{202E}age',
      });
      expect(confirm).toHaveTextContent(
        /^com_mindstone_skill_uninstall_confirm_named Tri\\u\{202E\}age$/,
      );
      expect(confirm.textContent).not.toContain('\u202E');
    });

    it('says what uninstalling means for a built-in, a skill with a draft and one without', async () => {
      lists([
        installed('integration-builder', 'Integration Builder'),
        installed('triage', 'Triage'),
        installed('weekly-report', 'Weekly report'),
        { id: 'triage', label: 'Triage', source: 'draft' },
        { id: 'integration-builder', label: 'Integration Builder', source: 'builtin' },
      ]);
      renderPage();
      const cases = [
        ['integration-builder', 'Integration Builder', 'com_mindstone_skill_uninstall_builtin'],
        ['triage', 'Triage', 'com_mindstone_skill_uninstall_draft_kept'],
        ['weekly-report', 'Weekly report', 'com_mindstone_skill_uninstall_no_draft'],
      ];
      const notes = cases.map(([, , note]) => note);
      for (const [id, label, note] of cases) {
        const question = await ask(id);
        expect(question).toHaveTextContent(`com_mindstone_skill_confirm_uninstall ${label}`);
        for (const other of notes) {
          if (other === note) expect(question).toHaveTextContent(other);
          else expect(question).not.toHaveTextContent(other);
        }
        fireEvent.click(
          within(question).getByRole('button', { name: 'com_mindstone_skill_cancel' }),
        );
      }
      expect(mockDelete).not.toHaveBeenCalled();
    });

    it('tells how to keep a copy only when the skill can be opened', async () => {
      const COPY = 'com_mindstone_skill_uninstall_copy_first';
      lists([
        installed('weekly-report', 'Weekly report'),
        { ...installed('broken-one', 'broken-one'), error: 'skills/broken-one/skill.json: bad' },
        installed('triage', 'Triage'),
        { id: 'triage', label: 'Triage', source: 'draft' },
      ]);
      renderPage();
      const opens = await ask('weekly-report');
      expect(opens).toHaveTextContent(`com_mindstone_skill_uninstall_no_draft ${COPY}`);
      // A skill with an error can't be opened, so the page doesn't say to open it.
      const broken = await ask('broken-one');
      expect(
        within(screen.getByTestId('ms-skill-installed-broken-one')).getAllByRole('button')[0],
      ).toBeDisabled();
      expect(broken).toHaveTextContent('com_mindstone_skill_uninstall_no_draft');
      expect(broken).not.toHaveTextContent(COPY);
      // A skill whose draft is kept has its copy already.
      expect(await ask('triage')).not.toHaveTextContent(COPY);
    });

    it('sends nothing on Cancel, and gives focus back to the Uninstall button', async () => {
      lists(SKILLS);
      renderPage();
      const question = await ask('weekly-report');
      const cancel = within(question).getByRole('button', { name: 'com_mindstone_skill_cancel' });
      expect(cancel).toHaveFocus();
      fireEvent.click(cancel);
      const row = screen.getByTestId('ms-skill-installed-weekly-report');
      expect(within(row).queryByRole('group')).toBeNull();
      expect(within(row).getByText(UNINSTALL)).toHaveFocus();
      expect(mockDelete).not.toHaveBeenCalled();
      expect(mockPost).not.toHaveBeenCalled();
      expect(screen.queryByRole('status')).toBeNull();
    });

    it('sends one DELETE for the skill, says so and reads the list again', async () => {
      lists(
        SKILLS,
        SKILLS.filter((skill) => skill.id !== 'weekly-report'),
      );
      renderPage();
      const question = await ask('weekly-report');
      const readsBefore = listReads();
      const confirm = within(question).getByRole('button', { name: CONFIRM });
      // A double click is one request.
      fireEvent.click(confirm);
      fireEvent.click(confirm);
      const status = await screen.findByRole('status');
      expect(status).toHaveTextContent('com_mindstone_skill_uninstalled Weekly report');
      expect(mockDelete).toHaveBeenCalledTimes(1);
      expect(mockDelete).toHaveBeenCalledWith(`${BASE}/skills/weekly-report`);
      await waitFor(() =>
        expect(screen.queryByTestId('ms-skill-installed-weekly-report')).toBeNull(),
      );
      expect(listReads()).toBe(readsBefore + 1);
      expect(screen.getByTestId('ms-skill-installed-big-one')).toBeInTheDocument();
      // The row is gone: focus is on what the page says about it.
      expect(status).toHaveFocus();
      // Advanced settings are off here, and uninstalling never asked for them.
      expect(screen.getByText('com_mindstone_skill_need_advanced')).toBeInTheDocument();
      expect(mockPost).not.toHaveBeenCalled();
    });

    it('keeps the buttons off while the request runs', async () => {
      lists(SKILLS);
      let answer: (value: unknown) => void = () => undefined;
      mockDelete.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
      renderPage();
      const question = await ask('weekly-report');
      const confirm = within(question).getByRole('button', { name: CONFIRM });
      fireEvent.click(confirm);
      await waitFor(() => expect(confirm).toBeDisabled());
      expect(
        within(question).getByRole('button', { name: 'com_mindstone_skill_cancel' }),
      ).toBeDisabled();
      expect(
        within(screen.getByTestId('ms-skill-installed-big-one')).getByText(UNINSTALL),
      ).toBeDisabled();
      // The skill being uninstalled can't be opened meanwhile; another one can.
      const rowButton = (id: string) =>
        within(screen.getByTestId(`ms-skill-installed-${id}`)).getAllByRole('button')[0];
      expect(rowButton('weekly-report')).toBeDisabled();
      expect(rowButton('big-one')).toBeEnabled();
      fireEvent.click(rowButton('weekly-report'));
      expect(mockGet).not.toHaveBeenCalledWith(`${BASE}/skills/weekly-report?source=installed`);
      fireEvent.click(confirm);
      answer({ ok: true });
      expect(await screen.findByRole('status')).toHaveTextContent(
        'com_mindstone_skill_uninstalled',
      );
      expect(mockDelete).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(rowButton('weekly-report')).toBeEnabled());
    });

    it('uninstalls the skill whose row was used, not the first one', async () => {
      lists(
        SKILLS,
        SKILLS.filter((skill) => skill.id !== 'big-one'),
      );
      renderPage();
      fireEvent.click(within(await ask('big-one')).getByRole('button', { name: CONFIRM }));
      expect(await screen.findByRole('status')).toHaveTextContent(
        'com_mindstone_skill_uninstalled Big one',
      );
      expect(mockDelete).toHaveBeenCalledTimes(1);
      expect(mockDelete).toHaveBeenCalledWith(`${BASE}/skills/big-one`);
      await waitFor(() => expect(screen.queryByTestId('ms-skill-installed-big-one')).toBeNull());
      expect(screen.getByTestId('ms-skill-installed-weekly-report')).toBeInTheDocument();
    });

    describe('when the list takes a moment to answer, as over a network', () => {
      /** After the DELETE is sent, the list (without the skill) is answered only after a delay. */
      function slowListAfter(remove: () => Promise<unknown>) {
        let sent = false;
        mockDelete.mockImplementation(() => {
          sent = true;
          return remove();
        });
        mockGet.mockImplementation((url: string) => {
          if (url === `${BASE}/permissions`)
            return Promise.resolve({ permissions: { advancedSettings: false } });
          if (url !== `${BASE}/skills`) return Promise.reject(new Error(`unexpected ${url}`));
          if (!sent) return Promise.resolve({ skills: SKILLS });
          const skills = SKILLS.filter((skill) => skill.id !== 'weekly-report');
          return new Promise((resolve) => setTimeout(() => resolve({ skills }), 30));
        });
      }
      const outcomes: [string, () => Promise<unknown>, string][] = [
        [
          'an uninstall',
          () => Promise.resolve({ ok: true }),
          'com_mindstone_skill_uninstalled Weekly report',
        ],
        [
          'a skill that was already gone',
          () => Promise.reject(refusal(404, { ok: false, error: 'none', code: 'not_found' })),
          'com_mindstone_skill_uninstall_already Weekly report',
        ],
      ];
      it.each(outcomes)('moves focus to the message after %s', async (_name, remove, text) => {
        slowListAfter(remove);
        renderPage();
        const question = await ask('weekly-report');
        fireEvent.click(within(question).getByRole('button', { name: CONFIRM }));
        const status = await screen.findByRole('status');
        expect(status).toHaveTextContent(text);
        // The message is there while the row still is: the list has not answered yet.
        expect(screen.getByTestId('ms-skill-installed-weekly-report')).toBeInTheDocument();
        await waitFor(() =>
          expect(screen.queryByTestId('ms-skill-installed-weekly-report')).toBeNull(),
        );
        expect(status).toHaveFocus();
      });
    });

    it('forgets the question when its skill leaves the list, so it does not come back with it', async () => {
      let drafts = 0;
      mockPost.mockImplementation(() => {
        drafts += 1;
        return Promise.resolve({ ok: true, skill: { id: 'integration-builder', source: 'draft' } });
      });
      mockGet.mockImplementation((url: string) => {
        if (url === `${BASE}/permissions`)
          return Promise.resolve({ permissions: { advancedSettings: false } });
        if (url.startsWith(`${BASE}/skills/`)) return Promise.resolve({ skill: DRAFT });
        // Gone after the first draft is made (removed elsewhere), back after the second.
        return Promise.resolve({
          skills: drafts === 1 ? SKILLS.filter((skill) => skill.id !== 'weekly-report') : SKILLS,
        });
      });
      renderPage();
      await ask('weekly-report');
      const draftOnce = async (count: number) => {
        const builtin = screen.getByTestId('ms-skill-builtin-integration-builder');
        fireEvent.click(
          within(builtin).getByRole('button', { name: 'com_mindstone_skill_start_from' }),
        );
        fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_create_draft' }));
        await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(count));
      };
      await draftOnce(1);
      await waitFor(() =>
        expect(screen.queryByTestId('ms-skill-installed-weekly-report')).toBeNull(),
      );
      await draftOnce(2);
      const row = await screen.findByTestId('ms-skill-installed-weekly-report');
      expect(within(row).queryByRole('group')).toBeNull();
      expect(within(row).getByText(UNINSTALL)).toBeInTheDocument();
      expect(mockDelete).not.toHaveBeenCalled();
    });

    it('closes the open skill when it is the one uninstalled', async () => {
      gateway(false, {
        ...DRAFT,
        id: 'weekly-report',
        label: 'Weekly report',
        source: 'installed',
      });
      mockDelete.mockResolvedValue({ ok: true });
      renderPage();
      const row = await screen.findByTestId('ms-skill-installed-weekly-report');
      fireEvent.click(within(row).getAllByRole('button')[0]);
      await screen.findByText(/TRIAGE-SKILL-BODY/);
      fireEvent.click(within(await ask('weekly-report')).getByRole('button', { name: CONFIRM }));
      await waitFor(() => expect(screen.queryByText(/TRIAGE-SKILL-BODY/)).toBeNull());
    });

    it('says a skill removed elsewhere was already uninstalled, and reads the list again', async () => {
      lists(SKILLS);
      mockDelete.mockRejectedValue(
        refusal(404, {
          ok: false,
          error: 'no installed skill named "weekly-report"',
          code: 'not_found',
        }),
      );
      renderPage();
      const question = await ask('weekly-report');
      const readsBefore = listReads();
      fireEvent.click(within(question).getByRole('button', { name: CONFIRM }));
      const status = await screen.findByRole('status');
      expect(status).toHaveTextContent('com_mindstone_skill_uninstall_already Weekly report');
      expect(status).not.toHaveTextContent('no installed skill');
      await waitFor(() => expect(listReads()).toBe(readsBefore + 1));
    });

    it("shows the gateway's own words when it refuses, and leaves the skill listed", async () => {
      lists(SKILLS);
      const error =
        'the folder of skill "weekly-report" is a link, not a folder in the skills directory; remove it on the host';
      mockDelete.mockRejectedValue(refusal(409, { ok: false, error, code: 'unsafe_path' }));
      renderPage();
      const question = await ask('weekly-report');
      const readsBefore = listReads();
      fireEvent.click(within(question).getByRole('button', { name: CONFIRM }));
      expect(await screen.findByRole('status')).toHaveTextContent(error);
      const row = screen.getByTestId('ms-skill-installed-weekly-report');
      await waitFor(() => expect(within(row).getByText(UNINSTALL)).toBeEnabled());
      expect(listReads()).toBe(readsBefore);
      // A refusal removed nothing, and the page doesn't say that anything may be gone.
      expect(screen.getByRole('status')).not.toHaveTextContent(
        'com_mindstone_skill_uninstall_unsure',
      );
      // A 404 that is not about the skill (no code) is shown as it came, not as "already uninstalled".
      mockDelete.mockRejectedValue(refusal(404, { ok: false, error: 'unknown admin endpoint' }));
      fireEvent.click(within(await ask('weekly-report')).getByRole('button', { name: CONFIRM }));
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent('unknown admin endpoint'),
      );
    });

    it.each([
      [
        'a gateway error (the proxy answers 502 with its own words)',
        () =>
          refusal(502, { ok: false, error: "the MindStone gateway couldn't handle the request" }),
      ],
      [
        'a timeout',
        () =>
          refusal(504, {
            ok: false,
            error: "the MindStone gateway didn't answer in time; it may still finish",
            code: 'gateway_timeout',
          }),
      ],
      ['no answer at all', () => new Error('Network Error')],
    ])(
      'says the skill may be half removed after %s, and shows the list as it is now',
      async (_name, failure) => {
        gateway(false, {
          ...DRAFT,
          id: 'weekly-report',
          label: 'Weekly report',
          source: 'installed',
        });
        mockDelete.mockRejectedValue(failure());
        renderPage();
        const row = await screen.findByTestId('ms-skill-installed-weekly-report');
        fireEvent.click(within(row).getAllByRole('button')[0]);
        await screen.findByText(/TRIAGE-SKILL-BODY/);
        const question = await ask('weekly-report');
        const readsBefore = listReads();
        fireEvent.click(within(question).getByRole('button', { name: CONFIRM }));
        const status = await screen.findByRole('status');
        expect(status).toHaveTextContent('com_mindstone_skill_uninstall_unsure Weekly report');
        expect(status).not.toHaveTextContent("couldn't handle");
        expect(status).not.toHaveTextContent('com_mindstone_not_changed');
        expect(status).toHaveClass('text-status-error');
        await waitFor(() => expect(listReads()).toBe(readsBefore + 1));
        // The open skill is closed: what it showed may no longer be there.
        await waitFor(() => expect(screen.queryByText(/TRIAGE-SKILL-BODY/)).toBeNull());
        // Still listed here, so it can be tried again; focus is on the message.
        await waitFor(() =>
          expect(
            within(screen.getByTestId('ms-skill-installed-weekly-report')).getByText(UNINSTALL),
          ).toBeEnabled(),
        );
        expect(status).toHaveFocus();
        expect(mockDelete).toHaveBeenCalledTimes(1);
      },
    );

    it('encodes the id in the URL', async () => {
      lists([installed('a/b?c#d', 'Odd')]);
      renderPage();
      fireEvent.click(within(await ask('a/b?c#d')).getByRole('button', { name: CONFIRM }));
      await waitFor(() => expect(mockDelete).toHaveBeenCalledWith(`${BASE}/skills/a%2Fb%3Fc%23d`));
    });
  });

  describe('row actions: View, Edit, Install and Disable (MindStone-Agent #287)', () => {
    const INSTALLED = {
      id: 'weekly-report',
      label: 'Weekly report',
      description: 'Writes the report',
      goal: 'A report every Friday',
      whenToUse: ['on Fridays', 'when asked for the week'],
      outputs: ['a summary'],
      safetyNotes: ['no names'],
      source: 'installed',
      skillMarkdown: '# Weekly report\n\nWEEKLY-BODY <img src=x onerror="alert(1)"> **bold**\n',
      outline: false,
    };
    /**
     * A gateway that keeps state: the list, the permission, and each skill's detail by
     * `<id>?source=<source>`. Disable and enable change the list as the gateway would.
     */
    function world(options: {
      skills?: Record<string, unknown>[];
      advanced?: boolean;
      details?: Record<string, Record<string, unknown>>;
    }) {
      const state = {
        skills: (options.skills ?? SKILLS).map((skill) => ({ ...skill })),
        advanced: options.advanced ?? true,
      };
      mockGet.mockImplementation((url: string) => {
        if (url === `${BASE}/skills`) return Promise.resolve({ skills: state.skills });
        if (url === `${BASE}/permissions`)
          return Promise.resolve({ permissions: { advancedSettings: state.advanced } });
        const key = url.slice(`${BASE}/skills/`.length);
        const detail = options.details?.[key];
        return detail
          ? Promise.resolve({ skill: detail })
          : Promise.reject(new Error(`unexpected ${url}`));
      });
      return state;
    }
    const row = (testId: string) => screen.findByTestId(testId);
    const named = (container: HTMLElement, name: string) =>
      within(container).getByRole('button', { name });
    const statusText = async () => (await screen.findByRole('status')).textContent ?? '';

    it('offers View, Edit, Install and Disable where each applies; built-ins are view-only', async () => {
      world({ advanced: true });
      renderPage();
      const installed = await row('ms-skill-installed-weekly-report');
      for (const name of [
        'com_mindstone_skill_view_named Weekly report',
        'com_mindstone_skill_edit_named Weekly report',
        'com_mindstone_skill_disable_named Weekly report',
        'com_mindstone_skill_uninstall_named Weekly report',
      ]) {
        expect(named(installed, name)).toBeEnabled();
      }
      expect(within(installed).queryByText('com_mindstone_skill_install')).toBeNull();
      const draft = await row('ms-skill-draft-triage');
      for (const name of [
        'com_mindstone_skill_view_named Triage',
        'com_mindstone_skill_edit_named Triage',
        'com_mindstone_skill_install_named Triage',
      ]) {
        expect(named(draft, name)).toBeEnabled();
      }
      expect(within(draft).queryByText('com_mindstone_skill_disable')).toBeNull();
      expect(within(draft).queryByText('com_mindstone_skill_uninstall')).toBeNull();
      const builtin = await row('ms-skill-builtin-integration-builder');
      expect(named(builtin, 'com_mindstone_skill_view_named Integration Builder')).toBeEnabled();
      expect(named(builtin, 'com_mindstone_skill_start_from')).toBeEnabled();
      for (const text of [
        'com_mindstone_skill_edit',
        'com_mindstone_skill_install',
        'com_mindstone_skill_disable',
        'com_mindstone_skill_enable',
        'com_mindstone_skill_uninstall',
      ]) {
        expect(within(builtin).queryByText(text)).toBeNull();
      }
      // A skill that doesn't load has nothing to view, edit or install.
      const broken = await row('ms-skill-draft-broken');
      expect(within(broken).getAllByRole('button')).toHaveLength(1);
    });

    it('View shows every field and SKILL.md as text, never as HTML, and nothing to edit', async () => {
      world({ details: { 'weekly-report?source=installed': INSTALLED } });
      renderPage();
      fireEvent.click(
        named(
          await row('ms-skill-installed-weekly-report'),
          'com_mindstone_skill_view_named Weekly report',
        ),
      );
      const body = await screen.findByText(/WEEKLY-BODY/);
      expect(mockGet).toHaveBeenCalledWith(`${BASE}/skills/weekly-report?source=installed`);
      expect(body.tagName).toBe('PRE');
      expect(body.textContent).toContain('<img src=x onerror="alert(1)"> **bold**');
      expect(document.querySelector('img')).toBeNull();
      expect(document.querySelector('strong')).toBeNull();
      for (const text of ['A report every Friday', 'on Fridays', 'a summary', 'no names']) {
        expect(screen.getByText(text)).toBeInTheDocument();
      }
      expect(screen.queryByRole('textbox')).toBeNull();
      // A built-in opens the same way, from its own source.
      world({
        details: {
          'integration-builder?source=builtin': {
            ...INSTALLED,
            id: 'integration-builder',
            label: 'Integration Builder',
            source: 'builtin',
            skillMarkdown: 'BUILTIN-BODY',
          },
        },
      });
      fireEvent.click(
        named(
          await row('ms-skill-builtin-integration-builder'),
          'com_mindstone_skill_view_named Integration Builder',
        ),
      );
      expect(await screen.findByText('BUILTIN-BODY')).toBeInTheDocument();
      expect(mockGet).toHaveBeenCalledWith(`${BASE}/skills/integration-builder?source=builtin`);
    });

    it('Edit of a draft fills every field, keeps the id, and saves the draft with force', async () => {
      world({
        details: {
          'triage?source=draft': {
            ...DRAFT,
            outputs: ['a tidy inbox'],
            skillMarkdown: '# Triage\n\nOWN-INSTRUCTIONS\n',
            outline: false,
          },
        },
      });
      renderPage();
      fireEvent.click(
        named(await row('ms-skill-draft-triage'), 'com_mindstone_skill_edit_named Triage'),
      );
      const field = (key: string) =>
        screen.getByLabelText(new RegExp(`^com_mindstone_skill_field_${key}`)) as
          | HTMLInputElement
          | HTMLTextAreaElement;
      await waitFor(() => expect(field('label').value).toBe('Triage'));
      expect(screen.getByText('com_mindstone_skill_edit_heading Triage')).toBeInTheDocument();
      expect(screen.getByRole('note')).toHaveTextContent('com_mindstone_skill_edit_draft_note');
      expect(field('id').value).toBe('triage');
      expect(field('id')).toHaveAttribute('readonly');
      expect(field('description').value).toBe('Sorts the inbox');
      expect(field('goal').value).toBe('An empty inbox');
      expect(field('when').value).toBe('when mail piles up');
      expect(field('outputs').value).toBe('a tidy inbox');
      expect(field('safety').value).toBe('never delete mail');
      expect(field('instructions').value).toBe('# Triage\n\nOWN-INSTRUCTIONS\n');
      // A built-in source can't be picked while editing.
      expect(screen.queryByLabelText(/^com_mindstone_skill_from$/)).toBeNull();
      fireEvent.change(field('goal'), { target: { value: 'Inbox zero' } });
      mockPost.mockResolvedValueOnce({ ok: true, skill: { id: 'triage', source: 'draft' } });
      fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_save_draft' }));
      await waitFor(() =>
        expect(mockPost).toHaveBeenCalledWith(`${BASE}/skills/drafts`, {
          id: 'triage',
          label: 'Triage',
          description: 'Sorts the inbox',
          goal: 'Inbox zero',
          whenToUse: ['when mail piles up'],
          outputs: ['a tidy inbox'],
          safetyNotes: ['never delete mail'],
          instructions: '# Triage\n\nOWN-INSTRUCTIONS\n',
          force: true,
        }),
      );
      expect(await statusText()).toContain('com_mindstone_skill_draft_saved triage');
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('Edit leaves out instructions that were only the outline, so the draft gets a new one', async () => {
      world({
        details: {
          'triage?source=draft': { ...DRAFT, skillMarkdown: '# Triage\n', outline: true },
        },
      });
      renderPage();
      fireEvent.click(
        named(await row('ms-skill-draft-triage'), 'com_mindstone_skill_edit_named Triage'),
      );
      const instructions = (await screen.findByLabelText(
        /^com_mindstone_skill_field_instructions/,
      )) as HTMLTextAreaElement;
      expect(instructions.value).toBe('');
      mockPost.mockResolvedValueOnce({ ok: true, skill: { id: 'triage', source: 'draft' } });
      fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_save_draft' }));
      await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
      expect(mockPost.mock.calls[0][1]).not.toHaveProperty('instructions');
      expect(mockPost.mock.calls[0][1]).toMatchObject({ id: 'triage', force: true });
    });

    it('Edit of an installed skill saves a draft of the same id, and says the active one stays live', async () => {
      world({
        details: {
          'weekly-report?source=installed': INSTALLED,
          // What the page opens after saving: the new draft.
          'weekly-report?source=draft': { ...INSTALLED, source: 'draft' },
        },
      });
      renderPage();
      fireEvent.click(
        named(
          await row('ms-skill-installed-weekly-report'),
          'com_mindstone_skill_edit_named Weekly report',
        ),
      );
      expect(await screen.findByRole('note')).toHaveTextContent(
        'com_mindstone_skill_edit_installed_note Weekly report',
      );
      mockPost.mockResolvedValueOnce({ ok: true, skill: { id: 'weekly-report', source: 'draft' } });
      fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_save_draft' }));
      await waitFor(() =>
        expect(mockPost).toHaveBeenCalledWith(`${BASE}/skills/drafts`, {
          id: 'weekly-report',
          label: 'Weekly report',
          description: 'Writes the report',
          goal: 'A report every Friday',
          whenToUse: ['on Fridays', 'when asked for the week'],
          outputs: ['a summary'],
          safetyNotes: ['no names'],
          instructions: INSTALLED.skillMarkdown,
          force: true,
        }),
      );
      expect(await statusText()).toContain('com_mindstone_skill_draft_saved_active weekly-report');
      // Saving never installs.
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('shows which version is live, and edits a pending draft rather than overwrite it', async () => {
      world({
        skills: [
          { id: 'weekly-report', label: 'Weekly report', source: 'installed', inPrompt: true },
          { id: 'weekly-report', label: 'Weekly report', source: 'draft' },
        ],
        details: {
          'weekly-report?source=draft': { ...INSTALLED, source: 'draft', goal: 'PENDING-GOAL' },
        },
      });
      renderPage();
      const installed = await row('ms-skill-installed-weekly-report');
      expect(installed).toHaveTextContent(
        'com_mindstone_skill_state_active · com_mindstone_skill_state_draft_pending',
      );
      expect(await row('ms-skill-draft-weekly-report')).toHaveTextContent(
        'com_mindstone_skill_state_draft_replaces',
      );
      fireEvent.click(named(installed, 'com_mindstone_skill_edit_named Weekly report'));
      await waitFor(() =>
        expect(
          (screen.getByLabelText(/^com_mindstone_skill_field_goal/) as HTMLTextAreaElement).value,
        ).toBe('PENDING-GOAL'),
      );
      expect(mockGet).toHaveBeenCalledWith(`${BASE}/skills/weekly-report?source=draft`);
      expect(mockGet).not.toHaveBeenCalledWith(`${BASE}/skills/weekly-report?source=installed`);
      expect(await statusText()).toContain('com_mindstone_skill_edit_pending_draft Weekly report');
      expect(screen.getByRole('note')).toHaveTextContent('com_mindstone_skill_edit_installed_note');
    });

    it('Install from a draft row: a 403, then installed after advanced settings are unlocked', async () => {
      const state = world({
        details: { 'triage?source=installed': { ...DRAFT, source: 'installed' } },
      });
      renderPage();
      const draft = await row('ms-skill-draft-triage');
      mockPost.mockImplementationOnce(() => {
        // Advanced settings ran out on the gateway since the page read them.
        state.advanced = false;
        return Promise.reject(
          refusal(403, { error: 'installing a skill needs the advanced-settings permission' }),
        );
      });
      fireEvent.click(named(draft, 'com_mindstone_skill_install_named Triage'));
      expect(await statusText()).toContain('advanced-settings permission');
      expect(mockPost).toHaveBeenLastCalledWith(`${BASE}/skills/triage/install`, {});
      // The page read the permission again, and says installing needs it.
      await waitFor(() =>
        expect(named(draft, 'com_mindstone_skill_install_named Triage')).toBeDisabled(),
      );
      expect(screen.getByText('com_mindstone_skill_need_advanced')).toBeInTheDocument();
      // The admin unlocks advanced settings with the banner, and the page reads them again.
      state.advanced = true;
      fireEvent.click(screen.getByTestId('ms-unlock-banner'));
      await waitFor(() =>
        expect(named(draft, 'com_mindstone_skill_install_named Triage')).toBeEnabled(),
      );
      mockPost.mockResolvedValueOnce({ ok: true, skill: { id: 'triage', source: 'installed' } });
      fireEvent.click(named(draft, 'com_mindstone_skill_install_named Triage'));
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          'com_mindstone_skill_installed triage',
        ),
      );
      expect(mockPost).toHaveBeenCalledTimes(2);
      expect(mockPost).toHaveBeenLastCalledWith(`${BASE}/skills/triage/install`, {});
    });

    it('asks before an install replaces an installed skill, then sends force', async () => {
      world({
        skills: [
          { id: 'weekly-report', label: 'Weekly report', source: 'installed', inPrompt: true },
          { id: 'weekly-report', label: 'Weekly report', source: 'draft' },
        ],
        details: { 'weekly-report?source=installed': INSTALLED },
      });
      renderPage();
      const draft = await row('ms-skill-draft-weekly-report');
      fireEvent.click(named(draft, 'com_mindstone_skill_install_named Weekly report'));
      const question = within(draft).getByRole('group');
      expect(question).toHaveTextContent(
        'com_mindstone_skill_confirm_install_replace Weekly report',
      );
      expect(mockPost).not.toHaveBeenCalled();
      // Cancel sends nothing.
      fireEvent.click(within(question).getByRole('button', { name: 'com_mindstone_skill_cancel' }));
      expect(within(draft).queryByRole('group')).toBeNull();
      expect(mockPost).not.toHaveBeenCalled();
      fireEvent.click(named(draft, 'com_mindstone_skill_install_named Weekly report'));
      mockPost.mockResolvedValueOnce({
        ok: true,
        skill: { id: 'weekly-report', source: 'installed' },
      });
      fireEvent.click(
        within(within(draft).getByRole('group')).getByRole('button', {
          name: 'com_mindstone_skill_install_replace_confirm Weekly report',
        }),
      );
      await waitFor(() =>
        expect(mockPost).toHaveBeenCalledWith(`${BASE}/skills/weekly-report/install`, {
          force: true,
        }),
      );
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it.each([
      [
        'a draft that does not load (422)',
        refusal(422, { error: 'Cannot install triage: SKILL.md missing', code: 'invalid_skill' }),
        'com_mindstone_skill_install_invalid triage Cannot install triage: SKILL.md missing',
      ],
      [
        'a draft that is gone (404)',
        refusal(404, { error: 'Cannot install triage: no draft', code: 'not_found' }),
        'com_mindstone_skill_install_no_draft triage',
      ],
    ])('says in plain words why %s was not installed', async (_name, failure, text) => {
      world({});
      renderPage();
      mockPost.mockRejectedValueOnce(failure);
      fireEvent.click(
        named(await row('ms-skill-draft-triage'), 'com_mindstone_skill_install_named Triage'),
      );
      expect(await statusText()).toContain(text);
      expect(screen.getByRole('status')).toHaveClass('text-status-error');
    });

    it('a 409 from an install it did not expect turns into the replace question', async () => {
      world({});
      renderPage();
      const draft = await row('ms-skill-draft-triage');
      mockPost.mockRejectedValueOnce(
        refusal(409, { error: 'skill "triage" is already installed', code: 'skill_exists' }),
      );
      fireEvent.click(named(draft, 'com_mindstone_skill_install_named Triage'));
      expect(await statusText()).toContain('already installed');
      expect(within(draft).getByRole('group')).toHaveTextContent(
        'com_mindstone_skill_confirm_install_replace Triage',
      );
    });

    it('Disable needs no advanced settings, the row then says Disabled, and Enable needs them', async () => {
      const state = world({ advanced: false });
      mockPost.mockImplementation((url: string) => {
        const match = /\/skills\/([^/]+)\/(disable|enable)$/.exec(url);
        if (match) {
          state.skills = state.skills.map((skill) =>
            skill.id === match[1] && skill.source === 'installed'
              ? { ...skill, disabled: match[2] === 'disable', inPrompt: match[2] === 'enable' }
              : skill,
          );
          return Promise.resolve({ ok: true, id: match[1], disabled: match[2] === 'disable' });
        }
        return Promise.reject(new Error(`unexpected ${url}`));
      });
      renderPage();
      const installed = await row('ms-skill-installed-weekly-report');
      expect(installed).toHaveTextContent('com_mindstone_skill_state_active');
      fireEvent.click(named(installed, 'com_mindstone_skill_disable_named Weekly report'));
      await waitFor(() =>
        expect(mockPost).toHaveBeenCalledWith(`${BASE}/skills/weekly-report/disable`),
      );
      expect(await statusText()).toContain('com_mindstone_skill_disabled Weekly report');
      await waitFor(() =>
        expect(installed).toHaveTextContent('com_mindstone_skill_state_disabled'),
      );
      expect(installed).not.toHaveTextContent('com_mindstone_skill_state_active');
      // Still installed and still removable; enabling waits for advanced settings.
      expect(named(installed, 'com_mindstone_skill_uninstall_named Weekly report')).toBeEnabled();
      const enable = named(installed, 'com_mindstone_skill_enable_named Weekly report');
      expect(enable).toBeDisabled();
      state.advanced = true;
      fireEvent.click(screen.getByTestId('ms-unlock-banner'));
      await waitFor(() =>
        expect(named(installed, 'com_mindstone_skill_enable_named Weekly report')).toBeEnabled(),
      );
      fireEvent.click(named(installed, 'com_mindstone_skill_enable_named Weekly report'));
      await waitFor(() =>
        expect(mockPost).toHaveBeenCalledWith(`${BASE}/skills/weekly-report/enable`),
      );
      expect(await statusText()).toContain('com_mindstone_skill_enabled Weekly report');
      await waitFor(() => expect(installed).toHaveTextContent('com_mindstone_skill_state_active'));
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it("shows the gateway's refusal of an enable, and reads the permission again", async () => {
      world({
        skills: [
          {
            id: 'weekly-report',
            label: 'Weekly report',
            source: 'installed',
            inPrompt: false,
            disabled: true,
          },
        ],
      });
      mockPost.mockRejectedValueOnce(
        refusal(403, {
          error: 'enabling a skill needs the advanced-settings permission',
          code: 'advanced',
        }),
      );
      renderPage();
      const installed = await row('ms-skill-installed-weekly-report');
      const reads = () =>
        mockGet.mock.calls.filter(([url]) => url === `${BASE}/permissions`).length;
      const before = reads();
      fireEvent.click(named(installed, 'com_mindstone_skill_enable_named Weekly report'));
      expect(await statusText()).toContain('advanced-settings permission');
      await waitFor(() => expect(reads()).toBe(before + 1));
    });

    describe('when the installed skill is disabled, nothing says it is live', () => {
      const DISABLED = {
        id: 'weekly-report',
        label: 'Weekly report',
        source: 'installed',
        inPrompt: false,
        disabled: true,
      };
      const PENDING = { id: 'weekly-report', label: 'Weekly report', source: 'draft' };

      it('labels the rows: Disabled with a draft pending, and a draft that keeps it disabled', async () => {
        world({ skills: [DISABLED, PENDING] });
        renderPage();
        const installed = await row('ms-skill-installed-weekly-report');
        expect(installed).toHaveTextContent(
          'com_mindstone_skill_state_disabled · com_mindstone_skill_state_draft_pending',
        );
        expect(installed).not.toHaveTextContent('com_mindstone_skill_state_active');
        const draft = await row('ms-skill-draft-weekly-report');
        expect(draft).toHaveTextContent('com_mindstone_skill_state_draft_replaces_disabled');
        expect(draft).not.toHaveTextContent(/com_mindstone_skill_state_draft_replaces(?!_)/);
      });

      it.each([
        ['with no draft pending', [DISABLED], 'installed'],
        ['editing the pending draft', [DISABLED, PENDING], 'draft'],
      ])(
        'Edit says the installed skill is disabled and stays so (%s)',
        async (_n, skills, from) => {
          world({
            skills,
            details: {
              [`weekly-report?source=${from}`]: { ...INSTALLED, source: from },
              'weekly-report?source=draft': { ...INSTALLED, source: 'draft' },
            },
          });
          renderPage();
          fireEvent.click(
            named(
              await row('ms-skill-installed-weekly-report'),
              'com_mindstone_skill_edit_named Weekly report',
            ),
          );
          const note = await screen.findByRole('note');
          expect(note).toHaveTextContent(
            'com_mindstone_skill_edit_installed_disabled_note Weekly report',
          );
          expect(note).not.toHaveTextContent(/com_mindstone_skill_edit_installed_note/);
          mockPost.mockResolvedValueOnce({
            ok: true,
            skill: { id: 'weekly-report', source: 'draft' },
          });
          fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_save_draft' }));
          await waitFor(() =>
            expect(screen.getByRole('status')).toHaveTextContent(
              'com_mindstone_skill_draft_saved_disabled weekly-report',
            ),
          );
          expect(screen.getByRole('status')).not.toHaveTextContent('draft_saved_active');
          expect(mockPost.mock.calls[0][1]).toMatchObject({ id: 'weekly-report', force: true });
        },
      );

      it('Install asks in words that keep it disabled, and says it stays disabled', async () => {
        world({
          skills: [DISABLED, PENDING],
          details: { 'weekly-report?source=installed': { ...INSTALLED, disabled: true } },
        });
        renderPage();
        const draft = await row('ms-skill-draft-weekly-report');
        fireEvent.click(named(draft, 'com_mindstone_skill_install_named Weekly report'));
        const question = within(draft).getByRole('group');
        expect(question).toHaveTextContent(
          'com_mindstone_skill_confirm_install_replace_disabled Weekly report',
        );
        expect(question).not.toHaveTextContent(/com_mindstone_skill_confirm_install_replace(?!_)/);
        mockPost.mockResolvedValueOnce({
          ok: true,
          skill: { id: 'weekly-report', source: 'installed' },
        });
        fireEvent.click(
          within(question).getByRole('button', {
            name: 'com_mindstone_skill_install_replace_confirm Weekly report',
          }),
        );
        await waitFor(() =>
          expect(screen.getByRole('status')).toHaveTextContent(
            'com_mindstone_skill_installed_disabled weekly-report',
          ),
        );
        expect(mockPost).toHaveBeenCalledWith(`${BASE}/skills/weekly-report/install`, {
          force: true,
        });
      });

      it('an install over an enabled skill still says it is active', async () => {
        world({
          skills: [{ ...DISABLED, disabled: undefined, inPrompt: true }, PENDING],
          details: { 'weekly-report?source=installed': INSTALLED },
        });
        renderPage();
        const draft = await row('ms-skill-draft-weekly-report');
        fireEvent.click(named(draft, 'com_mindstone_skill_install_named Weekly report'));
        mockPost.mockResolvedValueOnce({
          ok: true,
          skill: { id: 'weekly-report', source: 'installed' },
        });
        fireEvent.click(
          within(within(draft).getByRole('group')).getByRole('button', {
            name: 'com_mindstone_skill_install_replace_confirm Weekly report',
          }),
        );
        await waitFor(() =>
          expect(screen.getByRole('status')).toHaveTextContent(
            /com_mindstone_skill_installed weekly-report$/,
          ),
        );
      });
    });

    describe('when the installed skill is off by default, nothing says Disabled (MindStone-Agent #462)', () => {
      const OFF = {
        id: 'weekly-report',
        label: 'Weekly report',
        source: 'installed',
        inPrompt: false,
        disabled: true,
        offByDefault: true,
      };
      const PENDING = { id: 'weekly-report', label: 'Weekly report', source: 'draft' };

      const editOff = async () => {
        world({
          skills: [OFF],
          details: {
            'weekly-report?source=installed': { ...INSTALLED, disabled: true, offByDefault: true },
            'weekly-report?source=draft': { ...INSTALLED, source: 'draft' },
          },
        });
        renderPage();
        fireEvent.click(
          named(
            await row('ms-skill-installed-weekly-report'),
            'com_mindstone_skill_edit_named Weekly report',
          ),
        );
        return screen.findByRole('note');
      };

      it('Edit says the installed skill is Off', async () => {
        const note = await editOff();
        expect(note).toHaveTextContent('com_mindstone_skill_edit_installed_off_note Weekly report');
        expect(note).not.toHaveTextContent(
          /_disabled_note|com_mindstone_skill_edit_installed_note/,
        );
      });

      it('saving a draft of it says the installed skill stays Off', async () => {
        await editOff();
        mockPost.mockResolvedValueOnce({
          ok: true,
          skill: { id: 'weekly-report', source: 'draft' },
        });
        fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_save_draft' }));
        await waitFor(() =>
          expect(screen.getByRole('status')).toHaveTextContent(
            'com_mindstone_skill_draft_saved_off weekly-report',
          ),
        );
        expect(screen.getByRole('status')).not.toHaveTextContent(/draft_saved_(disabled|active)/);
      });

      it('Install says the skill stays Off', async () => {
        world({
          skills: [OFF, PENDING],
          details: {
            'weekly-report?source=installed': { ...INSTALLED, disabled: true, offByDefault: true },
          },
        });
        renderPage();
        const draft = await row('ms-skill-draft-weekly-report');
        fireEvent.click(named(draft, 'com_mindstone_skill_install_named Weekly report'));
        mockPost.mockResolvedValueOnce({
          ok: true,
          skill: { id: 'weekly-report', source: 'installed' },
        });
        fireEvent.click(
          within(within(draft).getByRole('group')).getByRole('button', {
            name: 'com_mindstone_skill_install_replace_confirm Weekly report',
          }),
        );
        await waitFor(() =>
          expect(screen.getByRole('status')).toHaveTextContent(
            'com_mindstone_skill_installed_off weekly-report',
          ),
        );
        expect(screen.getByRole('status')).not.toHaveTextContent('installed_disabled');
      });

      it('a skill the active persona turned on is live: its draft row never says Off', async () => {
        world({
          skills: [
            {
              ...OFF,
              disabled: undefined,
              inPrompt: true,
              onWithPersona: 'Business Development Specialist',
            },
            PENDING,
          ],
        });
        renderPage();
        const draft = await row('ms-skill-draft-weekly-report');
        expect(draft).toHaveTextContent(/com_mindstone_skill_state_draft_replaces(?!_)/);
        expect(draft).not.toHaveTextContent(/draft_replaces_(off|disabled)/);
      });
    });

    it('says when the gateway cannot read its list of disabled skills', async () => {
      mockGet.mockImplementation((url: string) => {
        if (url === `${BASE}/skills`)
          return Promise.resolve({
            skills: SKILLS.map((skill) =>
              skill.source === 'installed' ? { ...skill, disabled: true, inPrompt: false } : skill,
            ),
            disabledListError: 'disabled.json is a link',
          });
        return Promise.resolve({ permissions: { advancedSettings: true } });
      });
      renderPage();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'com_mindstone_skill_disabled_list_error disabled.json is a link',
      );
      expect(await row('ms-skill-installed-weekly-report')).toHaveTextContent(
        'com_mindstone_skill_state_disabled',
      );
    });
  });

  describe("the skills note's refusals on the page (MindStone-Agent #462)", () => {
    const NOTE = {
      show: true,
      state: 'open',
      usage: { known: true },
      etag: '"etag-1"',
      skills: [
        { id: 'deck-review', label: 'Deck review', lastLoad: null, listedBy: [], unused: true },
      ],
    };
    beforeEach(() => {
      mockGet.mockImplementation((url: string) => {
        if (url === `${BASE}/skills`) return Promise.resolve({ skills: [] });
        if (url === `${BASE}/permissions`)
          return Promise.resolve({ permissions: { advancedSettings: true } });
        if (url === `${BASE}/skill-defaults`) return Promise.resolve({ note: NOTE });
        return Promise.reject(new Error(`unexpected ${url}`));
      });
    });

    it('a refusal that leaves no note to show is an error on the page, and the list is read again', async () => {
      mockPost.mockRejectedValueOnce(
        refusal(409, {
          code: 'not_on',
          error: 'not a built-in skill that is on here: deck-review',
          note: { ...NOTE, show: false, skills: [] },
        }),
      );
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_note_trim' }));
      fireEvent.click(
        screen.getByRole('button', { name: 'com_mindstone_skill_note_confirm_one 1' }),
      );
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          'com_mindstone_skill_note_gone not a built-in skill that is on here: deck-review',
        ),
      );
      expect(screen.getByRole('status')).toHaveClass('text-status-error');
      expect(screen.queryByTestId('ms-skill-note')).toBeNull();
      await waitFor(() =>
        expect(mockGet.mock.calls.filter(([url]) => url === `${BASE}/skills`)).toHaveLength(2),
      );
      await waitFor(() => expect(screen.getByRole('status')).toHaveFocus());
    });

    it('a note closed elsewhere is said as news, not an error', async () => {
      mockPost.mockRejectedValueOnce(
        refusal(409, {
          code: 'note_closed',
          error: 'the note was closed (trimmed) since it was read; nothing changed',
          note: { ...NOTE, show: false, state: 'trimmed' },
        }),
      );
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_note_keep' }));
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent(
          'com_mindstone_skill_note_changed_closed',
        ),
      );
      expect(screen.getByRole('status')).toHaveClass('text-status-success');
    });
  });

  it('drafts a skill from scratch, then opens the draft for review', async () => {
    gateway(true);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_new_start' }));
    const type = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(new RegExp(`^${label}`)), { target: { value } });
    type('com_mindstone_skill_field_id', 'triage');
    type('com_mindstone_skill_field_label', 'Triage');
    type('com_mindstone_skill_field_description', 'Sorts the inbox');
    type('com_mindstone_skill_field_goal', 'An empty inbox');
    type('com_mindstone_skill_field_when', 'when mail piles up\n\n  on Mondays  ');
    mockPost.mockResolvedValueOnce({ ok: true, skill: { id: 'triage', source: 'draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_create_draft' }));
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith(`${BASE}/skills/drafts`, {
        id: 'triage',
        label: 'Triage',
        description: 'Sorts the inbox',
        goal: 'An empty inbox',
        whenToUse: ['when mail piles up', 'on Mondays'],
      }),
    );
    expect(await screen.findByText(/TRIAGE-SKILL-BODY/)).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledWith(`${BASE}/skills/triage?source=draft`);
  });

  it('drafts from a built-in, and replaces an existing draft only on a second click', async () => {
    gateway(true);
    renderPage();
    const row = await screen.findByTestId('ms-skill-builtin-integration-builder');
    fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_skill_start_from' }));
    // A built-in brings its own lists and instructions.
    expect(screen.queryByLabelText(/^com_mindstone_skill_field_instructions/)).toBeNull();
    fireEvent.change(screen.getByLabelText(/^com_mindstone_skill_field_goal/), {
      target: { value: 'Connect the CRM' },
    });
    mockPost.mockRejectedValueOnce(
      refusal(409, { error: 'Draft already exists; send force to replace it' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_create_draft' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Draft already exists');
    expect(mockPost).toHaveBeenLastCalledWith(`${BASE}/skills/drafts`, {
      fromBuiltin: 'integration-builder',
      goal: 'Connect the CRM',
    });
    mockPost.mockResolvedValueOnce({
      ok: true,
      skill: { id: 'integration-builder', source: 'draft' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_replace_draft' }));
    await waitFor(() =>
      expect(mockPost).toHaveBeenLastCalledWith(`${BASE}/skills/drafts`, {
        fromBuiltin: 'integration-builder',
        goal: 'Connect the CRM',
        force: true,
      }),
    );
  });

  it('building from a built-in that is already installed explains the taken id in plain words (MindStone-Agent #360)', async () => {
    // The default qa case: the built-in is also installed, and the draft keeps its id.
    const installedBuiltin = {
      id: 'integration-builder',
      label: 'Integration Builder',
      description: 'Builds integrations',
      source: 'installed',
      inPrompt: true,
    };
    mockGet.mockImplementation((url: string) => {
      if (url === `${BASE}/skills`)
        return Promise.resolve({ skills: [...SKILLS, installedBuiltin] });
      if (url === `${BASE}/permissions`)
        return Promise.resolve({ permissions: { advancedSettings: true } });
      if (url.startsWith(`${BASE}/skills/`)) return Promise.resolve({ skill: DRAFT });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    renderPage();
    const row = await screen.findByTestId('ms-skill-builtin-integration-builder');
    fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_skill_start_from' }));
    mockPost.mockRejectedValueOnce(
      refusal(409, {
        error:
          'Skill "integration-builder" is already installed at skills/integration-builder; send force to replace it',
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_create_draft' }));
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('com_mindstone_skill_id_installed integration-builder');
    expect(status).not.toHaveTextContent('send force');
    // The way forward the message names is there.
    expect(
      screen.getByRole('button', { name: 'com_mindstone_skill_replace_draft' }),
    ).toBeInTheDocument();
  });

  it('a taken id that a pending draft also holds keeps the gateway text (the draft is what Replace replaces)', async () => {
    const both = [
      ...SKILLS,
      {
        id: 'integration-builder',
        label: 'Integration Builder',
        description: 'x',
        source: 'installed',
        inPrompt: true,
      },
      {
        id: 'integration-builder',
        label: 'Integration Builder',
        description: 'x',
        source: 'draft',
      },
    ];
    mockGet.mockImplementation((url: string) => {
      if (url === `${BASE}/skills`) return Promise.resolve({ skills: both });
      if (url === `${BASE}/permissions`)
        return Promise.resolve({ permissions: { advancedSettings: true } });
      if (url.startsWith(`${BASE}/skills/`)) return Promise.resolve({ skill: DRAFT });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    renderPage();
    const row = await screen.findByTestId('ms-skill-builtin-integration-builder');
    fireEvent.click(within(row).getByRole('button', { name: 'com_mindstone_skill_start_from' }));
    mockPost.mockRejectedValueOnce(
      refusal(409, { error: 'Draft already exists (use --force to overwrite)' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_create_draft' }));
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Draft already exists');
    expect(status).not.toHaveTextContent('com_mindstone_skill_id_installed');
  });

  it('drops the Replace offer once the form changes', async () => {
    gateway(true);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_new_start' }));
    for (const [label, value] of [
      ['id', 'triage'],
      ['label', 'Triage'],
      ['description', 'Sorts the inbox'],
    ]) {
      fireEvent.change(screen.getByLabelText(new RegExp(`^com_mindstone_skill_field_${label}`)), {
        target: { value },
      });
    }
    mockPost.mockRejectedValueOnce(refusal(409, { error: 'Draft already exists' }));
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_create_draft' }));
    expect(
      await screen.findByRole('button', { name: 'com_mindstone_skill_replace_draft' }),
    ).toBeInTheDocument();
    // A different id is a different draft: forcing it would replace one never shown to the admin.
    fireEvent.change(screen.getByLabelText(/^com_mindstone_skill_field_id/), {
      target: { value: 'other-draft' },
    });
    expect(screen.queryByRole('button', { name: 'com_mindstone_skill_replace_draft' })).toBeNull();
  });
});

describe('draftBody', () => {
  const empty = {
    fromBuiltin: '',
    id: '',
    label: '',
    description: '',
    goal: '',
    whenToUse: '',
    outputs: '',
    safetyNotes: '',
    instructions: '',
  };

  it('sends only what was filled in, trimmed', () => {
    expect(
      draftBody({ ...empty, id: ' a ', label: 'L', description: 'D', goal: '   ' }, false),
    ).toEqual({
      id: 'a',
      label: 'L',
      description: 'D',
    });
  });

  it('keeps instructions as written and splits lists by line', () => {
    expect(
      draftBody(
        {
          ...empty,
          id: 'a',
          outputs: 'one\n two \n',
          instructions: '  # Keep\n',
          safetyNotes: '\n',
        },
        true,
      ),
    ).toEqual({ id: 'a', outputs: ['one', 'two'], instructions: '  # Keep\n', force: true });
  });

  it('never sends lists or instructions with a built-in', () => {
    expect(
      draftBody(
        { ...empty, fromBuiltin: 'integration-builder', outputs: 'x', instructions: 'y' },
        false,
      ),
    ).toEqual({ fromBuiltin: 'integration-builder' });
  });
});

describe('fieldsFromSkill (MindStone-Agent #287)', () => {
  const skill = {
    id: 'triage',
    label: 'Triage',
    description: 'Sorts the inbox',
    goal: 'An empty inbox',
    whenToUse: ['a', 'b'],
    outputs: [],
    safetyNotes: ['c'],
    skillMarkdown: '# Own\n',
  };

  it('round-trips every field through the form and back into the draft body', () => {
    expect(draftBody(fieldsFromSkill(skill), true)).toEqual({
      id: 'triage',
      label: 'Triage',
      description: 'Sorts the inbox',
      goal: 'An empty inbox',
      whenToUse: ['a', 'b'],
      safetyNotes: ['c'],
      instructions: '# Own\n',
      force: true,
    });
  });

  it('keeps SKILL.md as the instructions unless the gateway says it is only the outline', () => {
    expect(fieldsFromSkill({ ...skill, outline: true }).instructions).toBe('');
    expect(fieldsFromSkill({ ...skill, outline: false }).instructions).toBe('# Own\n');
    expect(fieldsFromSkill(skill).instructions).toBe('# Own\n');
  });
});

describe('Skill states on the Skills page (MindStone-Agent #462)', () => {
  const ROWS = [
    { id: 'qa', label: 'QA', description: 'Reviews work', source: 'installed', inPrompt: true },
    {
      id: 'deck-review',
      label: 'Deck review',
      description: 'Reviews decks',
      source: 'installed',
      inPrompt: false,
      disabled: true,
      offByDefault: true,
    },
    {
      id: 'control-mapping',
      label: 'Control mapping',
      description: 'Maps controls',
      source: 'installed',
      inPrompt: false,
      disabled: true,
      offByDefault: true,
      listedBy: [
        { kind: 'persona', id: 'grc-compliance-analyst', name: 'GRC / Compliance Analyst' },
      ],
    },
    {
      id: 'market-research',
      label: 'Market research',
      description: 'Researches',
      source: 'installed',
      inPrompt: true,
      offByDefault: true,
      onWithPersona: 'Business Development Specialist',
    },
    {
      id: 'weekly-report',
      label: 'Weekly report',
      description: 'Writes the report',
      source: 'installed',
      inPrompt: true,
    },
    {
      id: 'old-one',
      label: 'Old one',
      description: 'Turned off by an Admin',
      source: 'installed',
      inPrompt: false,
      disabled: true,
    },
  ];
  const states = (advanced: boolean) =>
    mockGet.mockImplementation((url: string) => {
      if (url === `${BASE}/skills`) return Promise.resolve({ skills: ROWS, loadOnDemand: true });
      if (url === `${BASE}/permissions`)
        return Promise.resolve({ permissions: { advancedSettings: advanced } });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
  afterEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
  });

  it('labels each state: On (default), On, Off, Off on with, On with, Disabled', async () => {
    states(true);
    renderPage();
    expect(await screen.findByTestId('ms-skill-installed-qa')).toHaveTextContent(
      'com_mindstone_skill_state_on_default',
    );
    expect(screen.getByTestId('ms-skill-installed-weekly-report')).toHaveTextContent(
      'com_mindstone_skill_state_active',
    );
    const off = screen.getByTestId('ms-skill-installed-deck-review');
    expect(off).toHaveTextContent('com_mindstone_skill_state_off');
    expect(off).not.toHaveTextContent('com_mindstone_skill_state_disabled');
    expect(screen.getByTestId('ms-skill-installed-control-mapping')).toHaveTextContent(
      'com_mindstone_skill_state_off_with GRC / Compliance Analyst',
    );
    expect(screen.getByTestId('ms-skill-installed-market-research')).toHaveTextContent(
      'com_mindstone_skill_state_on_with Business Development Specialist',
    );
    expect(screen.getByTestId('ms-skill-installed-old-one')).toHaveTextContent(
      'com_mindstone_skill_state_disabled',
    );
  });

  it('the installed heading counts every installed skill, and as on only the rows that say On', async () => {
    states(true);
    renderPage();
    await screen.findByTestId('ms-skill-installed-qa');
    // Six installed: qa On (default), weekly-report On, market-research On with a persona; deck-review Off,
    // control-mapping Off on with, old-one Disabled. Three are on.
    expect(
      screen.getByRole('heading', { name: 'com_mindstone_skill_installed_list 6 3' }),
    ).toBeInTheDocument();
  });

  it('offers Turn on for a skill off by default, and Enable only for one an Admin disabled', async () => {
    states(true);
    renderPage();
    const off = await screen.findByTestId('ms-skill-installed-deck-review');
    expect(
      within(off).getByRole('button', { name: 'com_mindstone_skill_turn_on_named Deck review' }),
    ).toHaveTextContent('com_mindstone_skill_turn_on');
    const disabled = screen.getByTestId('ms-skill-installed-old-one');
    expect(
      within(disabled).getByRole('button', { name: 'com_mindstone_skill_enable_named Old one' }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('ms-skill-installed-market-research')).getByRole('button', {
        name: 'com_mindstone_skill_disable_named Market research',
      }),
    ).toBeInTheDocument();
  });

  it('Turn on is the Enable action, and says it turned the skill on', async () => {
    states(true);
    mockPost.mockResolvedValue({ ok: true, id: 'deck-review', disabled: false });
    renderPage();
    const off = await screen.findByTestId('ms-skill-installed-deck-review');
    fireEvent.click(
      within(off).getByRole('button', { name: 'com_mindstone_skill_turn_on_named Deck review' }),
    );
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(`${BASE}/skills/deck-review/enable`));
    expect(
      await screen.findByText('com_mindstone_skill_turned_on Deck review'),
    ).toBeInTheDocument();
  });

  it('Turn on needs advanced settings, as Enable does', async () => {
    states(false);
    renderPage();
    const off = await screen.findByTestId('ms-skill-installed-deck-review');
    expect(
      within(off).getByRole('button', { name: 'com_mindstone_skill_turn_on_named Deck review' }),
    ).toBeDisabled();
  });

  it('never says Disabled about a skill that is Off by default: a draft of it, its install confirm', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === `${BASE}/skills`)
        return Promise.resolve({
          skills: [
            ...ROWS,
            { id: 'deck-review', label: 'Deck review', description: 'My edit', source: 'draft' },
          ],
          loadOnDemand: true,
        });
      if (url === `${BASE}/permissions`)
        return Promise.resolve({ permissions: { advancedSettings: true } });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    renderPage();
    const draft = await screen.findByTestId('ms-skill-draft-deck-review');
    expect(draft).toHaveTextContent('com_mindstone_skill_state_draft_replaces_off');
    expect(draft).not.toHaveTextContent('_disabled');
    fireEvent.click(
      within(draft).getByRole('button', { name: 'com_mindstone_skill_install_named Deck review' }),
    );
    expect(
      await screen.findByText('com_mindstone_skill_confirm_install_replace_off Deck review'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/confirm_install_replace_disabled/)).toBeNull();
  });

  it('a skill an Admin disabled still reads Disabled on its draft row', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === `${BASE}/skills`)
        return Promise.resolve({
          skills: [
            ...ROWS,
            { id: 'old-one', label: 'Old one', description: 'Edit', source: 'draft' },
          ],
          loadOnDemand: true,
        });
      if (url === `${BASE}/permissions`)
        return Promise.resolve({ permissions: { advancedSettings: true } });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    renderPage();
    expect(await screen.findByTestId('ms-skill-draft-old-one')).toHaveTextContent(
      'com_mindstone_skill_state_draft_replaces_disabled',
    );
  });

  it('shows On with a persona and over the budget together', async () => {
    mockGet.mockImplementation((url: string) => {
      if (url === `${BASE}/skills`)
        return Promise.resolve({
          skills: [
            {
              id: 'market-research',
              label: 'Market research',
              description: 'Researches',
              source: 'installed',
              inPrompt: false,
              overBudget: true,
              offByDefault: true,
              onWithPersona: 'Business Development Specialist',
            },
          ],
          loadOnDemand: true,
        });
      if (url === `${BASE}/permissions`)
        return Promise.resolve({ permissions: { advancedSettings: true } });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    renderPage();
    const row = await screen.findByTestId('ms-skill-installed-market-research');
    expect(row).toHaveTextContent(
      'com_mindstone_skill_state_on_with Business Development Specialist · com_mindstone_skill_state_over_budget_on_demand',
    );
  });
});
