import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import SkillDefaultsNote, { type SkillDefaultsNoteData } from '../SkillDefaultsNote';

jest.mock('~/hooks', () => {
  const localize = (key: string, values?: Record<string, string>) =>
    values ? `${key} ${Object.values(values).join(' ')}` : key;
  return { useLocalize: () => localize };
});

const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
}));

const BASE = '/api/mindstone/admin';
const NOTE: SkillDefaultsNoteData = {
  show: true,
  state: 'open',
  usage: {
    since: '2026-10-01T00:00:00.000Z',
    judgeableFrom: '2026-10-31T00:00:00.000Z',
    known: true,
  },
  etag: '"etag-1"',
  skills: [
    {
      id: 'assessment-plan',
      label: 'Security assessment plan',
      lastLoad: null,
      listedBy: [],
      unused: true,
    },
    {
      id: 'control-mapping',
      label: 'Control mapping',
      lastLoad: null,
      listedBy: [
        { kind: 'persona', id: 'grc-compliance-analyst', name: 'GRC / Compliance Analyst' },
      ],
      unused: false,
    },
    { id: 'deck-review', label: 'Deck review', lastLoad: null, listedBy: [], unused: true },
    {
      id: 'market-research',
      label: 'Market research',
      lastLoad: '2026-12-12T09:00:00.000Z',
      listedBy: [],
      unused: false,
    },
    { id: 'meeting-notes', label: 'Meeting notes', lastLoad: null, listedBy: [], unused: true },
  ],
};
const refusal = (status: number, data: Record<string, unknown>) => ({ response: { status, data } });

function renderNote(onChanged = jest.fn()) {
  render(<SkillDefaultsNote onChanged={onChanged} />);
  return onChanged;
}
const box = (id: string) => within(screen.getByTestId(`ms-skill-note-${id}`)).getByRole('checkbox');

describe('The skills note on an upgraded install (MindStone-Agent #462)', () => {
  afterEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
  });

  it('shows nothing on a gateway without the note, or when the note is closed', async () => {
    mockGet.mockRejectedValueOnce(refusal(404, { error: 'unknown admin endpoint' }));
    const { unmount } = render(<SkillDefaultsNote onChanged={jest.fn()} />);
    await waitFor(() => expect(mockGet).toHaveBeenCalledWith(`${BASE}/skill-defaults`));
    expect(screen.queryByTestId('ms-skill-note')).toBeNull();
    unmount();
    mockGet.mockResolvedValueOnce({ note: { ...NOTE, show: false, state: 'kept' } });
    render(<SkillDefaultsNote onChanged={jest.fn()} />);
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('ms-skill-note')).toBeNull();
  });

  it('says how many built-ins are on, with the two actions', async () => {
    mockGet.mockResolvedValue({ note: NOTE });
    renderNote();
    expect(await screen.findByText('com_mindstone_skill_note_title 5')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'com_mindstone_skill_note_trim' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'com_mindstone_skill_note_keep' }),
    ).toBeInTheDocument();
    // The list waits for the Admin to ask for it.
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('lists every skill on, with its last use and what lists it; the unused ones start checked', async () => {
    mockGet.mockResolvedValue({ note: NOTE });
    renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_note_trim' }));
    expect(screen.getAllByRole('checkbox')).toHaveLength(5);
    expect(box('assessment-plan')).toBeChecked();
    expect(box('deck-review')).toBeChecked();
    expect(box('meeting-notes')).toBeChecked();
    expect(box('control-mapping')).not.toBeChecked();
    expect(box('market-research')).not.toBeChecked();
    expect(screen.getByTestId('ms-skill-note-market-research')).toHaveTextContent(
      'com_mindstone_skill_note_last_used',
    );
    expect(screen.getByTestId('ms-skill-note-deck-review')).toHaveTextContent(
      'com_mindstone_skill_note_no_record',
    );
    expect(screen.getByTestId('ms-skill-note-control-mapping')).toHaveTextContent(
      'com_mindstone_skill_note_listed_by com_mindstone_skill_note_lister_persona GRC / Compliance Analyst',
    );
    expect(
      screen.getByRole('button', { name: 'com_mindstone_skill_note_confirm 3' }),
    ).toBeEnabled();
  });

  it('warns before confirming a skill a persona still turns on', async () => {
    mockGet.mockResolvedValue({ note: NOTE });
    renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_note_trim' }));
    // The live region is in place, empty, before the box is checked, so the warning is a change to it.
    const warning = screen.getByTestId('ms-skill-note-warning-control-mapping');
    expect(warning).toHaveAttribute('role', 'status');
    expect(warning).toBeEmptyDOMElement();
    fireEvent.click(box('control-mapping'));
    expect(screen.getByTestId('ms-skill-note-warning-control-mapping')).toBe(warning);
    expect(warning).toHaveTextContent(
      'com_mindstone_skill_note_still_on com_mindstone_skill_note_lister_persona GRC / Compliance Analyst',
    );
    fireEvent.click(box('control-mapping'));
    expect(warning).toBeEmptyDOMElement();
  });

  it('turns off exactly the checked skills, with the etag it read, then hands the result to the page', async () => {
    mockGet.mockResolvedValue({ note: NOTE });
    mockPost.mockResolvedValue({
      ok: true,
      turnedOff: [],
      note: { ...NOTE, show: false, state: 'trimmed' },
    });
    const onChanged = renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_note_trim' }));
    // The Admin unchecks one suggestion and checks the persona-listed skill.
    fireEvent.click(box('meeting-notes'));
    fireEvent.click(box('control-mapping'));
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_note_confirm 3' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
    expect(mockPost).toHaveBeenCalledWith(`${BASE}/skill-defaults/trim`, {
      skills: ['assessment-plan', 'control-mapping', 'deck-review'],
      etag: '"etag-1"',
    });
    await waitFor(() =>
      expect(onChanged).toHaveBeenCalledWith(
        'com_mindstone_skill_note_trimmed Security assessment plan, Control mapping, Deck review',
      ),
    );
    expect(screen.queryByTestId('ms-skill-note')).toBeNull();
  });

  it('sends nothing with no skill checked', async () => {
    mockGet.mockResolvedValue({ note: NOTE });
    renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_note_trim' }));
    for (const id of ['assessment-plan', 'deck-review', 'meeting-notes']) fireEvent.click(box(id));
    const confirm = screen.getByRole('button', { name: 'com_mindstone_skill_note_confirm 0' });
    expect(confirm).toBeDisabled();
    fireEvent.click(confirm);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('shows the list again as it is now when the skills changed since it was read', async () => {
    mockGet.mockResolvedValue({ note: NOTE });
    const fresh: SkillDefaultsNoteData = {
      ...NOTE,
      etag: '"etag-2"',
      skills: NOTE.skills
        .filter((skill) => skill.id !== 'deck-review')
        .map((skill) =>
          skill.id === 'meeting-notes'
            ? { ...skill, unused: false, lastLoad: '2026-12-14T08:00:00.000Z' }
            : skill,
        ),
    };
    mockPost.mockRejectedValueOnce(
      refusal(409, { code: 'state_changed', error: 'changed', note: fresh }),
    );
    const onChanged = renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_note_trim' }));
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_note_confirm 3' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('com_mindstone_skill_note_changed');
    expect(onChanged).not.toHaveBeenCalled();
    expect(screen.getAllByRole('checkbox')).toHaveLength(4);
    expect(box('meeting-notes')).not.toBeChecked();
    expect(box('assessment-plan')).toBeChecked();
    mockPost.mockResolvedValueOnce({ ok: true });
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_note_confirm_one 1' }));
    await waitFor(() =>
      expect(mockPost).toHaveBeenLastCalledWith(`${BASE}/skill-defaults/trim`, {
        skills: ['assessment-plan'],
        etag: '"etag-2"',
      }),
    );
  });

  it('keeps them: the note closes for good', async () => {
    mockGet.mockResolvedValue({ note: NOTE });
    mockPost.mockResolvedValue({ ok: true, note: { ...NOTE, show: false, state: 'kept' } });
    const onChanged = renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_note_keep' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith(`${BASE}/skill-defaults/keep`, {}));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith('com_mindstone_skill_note_kept'));
    expect(screen.queryByTestId('ms-skill-note')).toBeNull();
  });

  it('says when it can suggest, before recording has run 30 days', async () => {
    mockGet.mockResolvedValue({
      note: {
        ...NOTE,
        usage: {
          since: '2026-12-10T00:00:00.000Z',
          judgeableFrom: '2027-01-09T00:00:00.000Z',
          known: false,
          unknownReason: 'too_soon',
        },
        skills: NOTE.skills.map((skill) => ({ ...skill, unused: false })),
      },
    });
    renderNote();
    expect(await screen.findByTestId('ms-skill-note-usage')).toHaveTextContent(
      'com_mindstone_skill_note_too_soon',
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_note_trim' }));
    expect(
      screen.getAllByRole('checkbox').every((input) => !(input as HTMLInputElement).checked),
    ).toBe(true);
  });

  it('shows a refusal without a note as it came', async () => {
    mockGet.mockResolvedValue({ note: NOTE });
    mockPost.mockRejectedValueOnce(
      refusal(400, { code: 'default_skill', error: 'qa is on by default' }),
    );
    renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_note_trim' }));
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_note_confirm 3' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('qa is on by default');
  });

  it('closes when the refusal says the note was closed elsewhere, and tells the page', async () => {
    mockGet.mockResolvedValue({ note: NOTE });
    mockPost.mockRejectedValueOnce(
      refusal(409, {
        code: 'note_closed',
        error: 'closed',
        note: { ...NOTE, show: false, state: 'kept', etag: '"etag-k"' },
      }),
    );
    const onChanged = renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_note_trim' }));
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_note_confirm 3' }));
    await waitFor(() =>
      expect(onChanged).toHaveBeenCalledWith('com_mindstone_skill_note_changed_closed'),
    );
    expect(screen.queryByTestId('ms-skill-note')).toBeNull();
  });

  it('a Keep the gateway refuses because the note was closed elsewhere closes it too, and tells the page', async () => {
    mockGet.mockResolvedValue({ note: NOTE });
    mockPost.mockRejectedValueOnce(
      refusal(409, {
        code: 'note_closed',
        error: 'the note was closed (trimmed) since it was read; nothing changed',
        note: { ...NOTE, show: false, state: 'trimmed', etag: '"etag-t"' },
      }),
    );
    const onChanged = renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_note_keep' }));
    await waitFor(() =>
      expect(onChanged).toHaveBeenCalledWith('com_mindstone_skill_note_changed_closed'),
    );
    expect(screen.queryByTestId('ms-skill-note')).toBeNull();
  });

  it.each([
    [
      'a trim',
      'com_mindstone_skill_note_confirm 3',
      {
        code: 'not_on',
        error: 'not on here now: deck-review',
        note: { ...NOTE, show: false, state: 'open', skills: [] },
      },
    ],
    [
      'a Keep',
      'com_mindstone_skill_note_keep',
      {
        code: 'no_note',
        error: 'there is no note to close on this install',
        note: { ...NOTE, show: false },
      },
    ],
  ])(
    'any other refusal whose note cannot show gives the page the gateway words as an error, not "closed elsewhere" (%s)',
    async (_n, button, body) => {
      mockGet.mockResolvedValue({ note: NOTE });
      mockPost.mockRejectedValueOnce(refusal(409, body));
      const onChanged = renderNote();
      if (button !== 'com_mindstone_skill_note_keep') {
        fireEvent.click(
          await screen.findByRole('button', { name: 'com_mindstone_skill_note_trim' }),
        );
      }
      fireEvent.click(await screen.findByRole('button', { name: button }));
      await waitFor(() =>
        expect(onChanged).toHaveBeenCalledWith(
          `com_mindstone_skill_note_gone ${body.error}`,
          false,
        ),
      );
      expect(onChanged).not.toHaveBeenCalledWith('com_mindstone_skill_note_changed_closed');
      expect(screen.queryByTestId('ms-skill-note')).toBeNull();
    },
  );

  it('drops a full stop at the end of the gateway words, so the line has one', async () => {
    mockGet.mockResolvedValue({ note: NOTE });
    mockPost.mockRejectedValueOnce(
      refusal(409, { code: 'no_note', error: 'nothing to close.', note: { ...NOTE, show: false } }),
    );
    const onChanged = renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_note_keep' }));
    await waitFor(() =>
      expect(onChanged).toHaveBeenCalledWith(
        'com_mindstone_skill_note_gone nothing to close',
        false,
      ),
    );
  });

  it('a refusal with no words of its own says so plainly, once', async () => {
    mockGet.mockResolvedValue({ note: NOTE });
    mockPost.mockRejectedValueOnce(
      refusal(409, { code: 'no_note', note: { ...NOTE, show: false } }),
    );
    const onChanged = renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_note_keep' }));
    await waitFor(() =>
      expect(onChanged).toHaveBeenCalledWith('com_mindstone_skill_note_gone_plain', false),
    );
  });

  it('after a refusal that refreshed the list with nothing to suggest, focus goes to the line saying so', async () => {
    mockGet.mockResolvedValue({ note: NOTE });
    const fresh: SkillDefaultsNoteData = {
      ...NOTE,
      etag: '"etag-2"',
      skills: NOTE.skills.map((skill) => ({ ...skill, unused: false })),
    };
    mockPost.mockRejectedValueOnce(
      refusal(409, { code: 'state_changed', error: 'changed', note: fresh }),
    );
    renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_note_trim' }));
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_note_confirm 3' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('com_mindstone_skill_note_changed');
    expect(
      screen.getByRole('button', { name: 'com_mindstone_skill_note_confirm 0' }),
    ).toBeDisabled();
    await waitFor(() => expect(alert).toHaveFocus());
  });

  it('says when the note cannot be read, but not for an older gateway or a caller refused', async () => {
    mockGet.mockRejectedValueOnce(refusal(500, { error: 'gateway down' }));
    const { unmount } = render(<SkillDefaultsNote onChanged={jest.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'com_mindstone_skill_note_unreadable gateway down',
    );
    unmount();
    mockGet.mockRejectedValueOnce(new Error('Network Error'));
    const second = render(<SkillDefaultsNote onChanged={jest.fn()} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Network Error');
    second.unmount();
    for (const status of [404, 403]) {
      mockGet.mockRejectedValueOnce(refusal(status, { error: 'no' }));
      const view = render(<SkillDefaultsNote onChanged={jest.fn()} />);
      await waitFor(() => expect(mockGet).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByTestId('ms-skill-note')).toBeNull();
      view.unmount();
    }
  });

  it('says one skill in the singular', async () => {
    mockGet.mockResolvedValue({ note: { ...NOTE, skills: [NOTE.skills[0]] } });
    renderNote();
    expect(await screen.findByText('com_mindstone_skill_note_title_one 1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_note_trim' }));
    expect(
      screen.getByRole('button', { name: 'com_mindstone_skill_note_confirm_one 1' }),
    ).toBeEnabled();
  });

  it('names a lister as a persona or a workflow, and keeps a status region for the warning', async () => {
    const skills = [
      {
        ...NOTE.skills[0],
        listedBy: [{ kind: 'workflow' as const, id: 'weekly', name: 'Weekly flow' }],
      },
    ];
    mockGet.mockResolvedValue({ note: { ...NOTE, skills } });
    renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'com_mindstone_skill_note_trim' }));
    expect(screen.getByTestId('ms-skill-note-assessment-plan')).toHaveTextContent(
      'com_mindstone_skill_note_lister_workflow Weekly flow',
    );
    expect(screen.getByTestId('ms-skill-note-warning-assessment-plan')).toHaveAttribute(
      'role',
      'status',
    );
  });

  it('moves focus into the list when it opens, and back to its button on Cancel', async () => {
    mockGet.mockResolvedValue({ note: NOTE });
    renderNote();
    const trim = await screen.findByRole('button', { name: 'com_mindstone_skill_note_trim' });
    fireEvent.click(trim);
    expect(box('assessment-plan')).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'com_mindstone_skill_note_cancel' }));
    expect(screen.getByRole('button', { name: 'com_mindstone_skill_note_trim' })).toHaveFocus();
  });
});
