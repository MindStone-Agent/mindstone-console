/**
 * "Talks to my other agents" (MindStone-Agent #534, the one-model condition; #619 A2): the same
 * control for both scopes, one-way pairs shown as neither on nor off and changed only through a
 * confirm, and every control that can't change saying why.
 */
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { AgentsScope, TalksDraft, TalksInput } from '../types';
import {
  adminNewTalksInput,
  adminTalksInput,
  draftFromInput,
  talksChanges,
  talksForCreate,
  userTalksInput,
} from '../talksInput';
import { adminAgent, adminOptions, userAgent, userAgents } from 'test/agentsFixtures';
import TalksWithChoice from '../TalksWithChoice';

jest.mock('~/hooks', () => ({
  useLocalize: () => jest.requireActual('test/agentsSpec').localizeEnglish,
}));

function Harness({
  input,
  scope = 'admin',
  onDraft,
}: {
  input: TalksInput;
  scope?: AgentsScope;
  onDraft?: (draft: TalksDraft) => void;
}) {
  const [draft, setDraft] = useState(() => draftFromInput(input));
  return (
    <TalksWithChoice
      scope={scope}
      input={input}
      value={draft}
      onChange={(next) => {
        setDraft(next);
        onDraft?.(next);
      }}
    />
  );
}

const ONE_WAY = adminTalksInput(
  adminAgent({
    pairView: [
      { id: 'default', name: 'MindStone', state: 'on' },
      {
        id: 'writer',
        name: 'Writer',
        state: 'one-way',
        reason:
          "agents.research_bot.delegation.mayAsk doesn't name writer, so research_bot can't ask it.",
        reasonCode: 'may_ask',
      },
    ],
  }),
  adminOptions(),
);

const ADMIN_OFF_NOTE =
  "Turning this off takes this agent out of every other agent's list. Turning it back on doesn't restore your earlier choices. It then talks with every agent whose switch is on.";
const USER_OFF_NOTE =
  "While this is off, this agent doesn't ask your other agents and they don't ask it. Turning it back on brings back the pairs you chose before.";
const OTHERS_OFF_NOTE =
  "Pairs with agents whose own switch is off stay off until that agent's switch is on.";

const pairBox = (id: string) => screen.getByTestId(`ms-talks-pair-toggle-${id}`);
const switchBox = () => screen.getByTestId('ms-talks-switch');

function describedText(element: HTMLElement): string {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

/** The control's shape: each element's tag, role, checked state and whether it is disabled. */
function structure(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('*')).map((element) =>
    [
      element.tagName,
      element.getAttribute('role') ?? '',
      element.getAttribute('aria-checked') ?? '',
      (element as HTMLButtonElement).disabled ? 'disabled' : '',
      // The off note's words differ on purpose: each says what the switch does in its own scope.
      element.children.length === 0 && element.getAttribute('data-testid') !== 'ms-talks-off-note'
        ? (element.textContent ?? '')
        : '',
    ].join('|'),
  );
}

describe('TalksWithChoice', () => {
  it('a new agent starts with the switch on and every pair on', () => {
    render(<Harness input={adminNewTalksInput(adminOptions())} />);
    expect(switchBox()).toHaveAttribute('aria-checked', 'true');
    expect(pairBox('default')).toHaveAttribute('aria-checked', 'true');
    expect(pairBox('research_bot')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('ms-talks-with')).toHaveAttribute(
      'data-component',
      'TalksWithChoice',
    );
  });

  it('the same structure for an admin input and a user input, differing only in data-scope', () => {
    const own = userAgents();
    const userInput = userTalksInput(own[0], own);
    const adminInput = adminTalksInput(
      adminAgent({
        pairView: [
          { id: 'b', name: 'Researcher', state: 'on' },
          { id: 'c', name: 'Writer', state: 'off' },
        ],
      }),
      adminOptions(),
    );
    const admin = render(<Harness input={adminInput} scope="admin" />);
    const adminShape = structure(admin.container);
    const adminRoot = screen.getByTestId('ms-talks-with');
    expect(adminRoot).toHaveAttribute('data-scope', 'admin');
    admin.unmount();
    const user = render(<Harness input={userInput} scope="user" />);
    expect(screen.getByTestId('ms-talks-with')).toHaveAttribute('data-scope', 'user');
    expect(screen.getByTestId('ms-talks-with')).toHaveAttribute(
      'data-component',
      'TalksWithChoice',
    );
    expect(structure(user.container)).toEqual(adminShape);
  });

  it('userTalksInput maps talks/talksWith/talksAvailable (§3.8.5) to the same input', () => {
    const own = userAgents();
    expect(userTalksInput(own[0], own)).toEqual({
      talks: 'on',
      pairs: [
        { id: 'ua-bbbbbbbbbbbb', name: 'Researcher', state: 'on' },
        { id: 'ua-cccccccccccc', name: 'Writer', state: 'off' },
      ],
      available: { ok: true },
      remembersPairs: true,
    });
    const off = userAgent({ talks: false, talksWith: [] });
    expect(userTalksInput(off, own).talks).toBe('off');
    expect(userTalksInput(userAgent({ talks: undefined }), own).talks).toBe('on');
    const managed = userAgent({
      talksAvailable: {
        ok: true,
        code: 'policy',
        reason: 'Your administrator manages this setting.',
      },
    });
    expect(userTalksInput(managed, own).available).toEqual({
      ok: false,
      managed: true,
      reason: 'Your administrator manages this setting.',
    });
  });

  it('a one-way row is neither checked nor unchecked (aria-checked mixed) and shows its reason', () => {
    render(<Harness input={ONE_WAY} />);
    expect(pairBox('writer')).toHaveAttribute('aria-checked', 'mixed');
    expect(pairBox('writer')).not.toBeDisabled();
    expect(describedText(pairBox('writer'))).toBe(
      "One-way, set in config. agents.research_bot.delegation.mayAsk doesn't name writer, so research_bot can't ask it. ",
    );
  });

  it('changing a one-way row opens the confirm, and cancelling sends nothing', () => {
    const onDraft = jest.fn();
    render(<Harness input={ONE_WAY} onDraft={onDraft} />);
    fireEvent.click(pairBox('writer'));
    expect(onDraft).not.toHaveBeenCalled();
    expect(screen.queryByTestId('ms-talks-confirm')?.textContent).toContain(
      'This agent and Writer are set one way in the config.',
    );
    expect(pairBox('writer')).toHaveAttribute('aria-checked', 'mixed');
    fireEvent.click(screen.getByTestId('ms-talks-confirm-cancel'));
    expect(screen.queryByTestId('ms-talks-confirm')).toBeNull();
    expect(onDraft).not.toHaveBeenCalled();
    expect(pairBox('writer')).toHaveAttribute('aria-checked', 'mixed');
  });

  it('the confirm offers two-way and off both ways, each sent with confirmOneWay', () => {
    for (const [button, state] of [
      ['ms-talks-confirm-on', 'on'],
      ['ms-talks-confirm-off', 'off'],
    ] as const) {
      const onDraft = jest.fn();
      const view = render(<Harness input={ONE_WAY} onDraft={onDraft} />);
      fireEvent.click(pairBox('writer'));
      expect(screen.getByTestId('ms-talks-confirm-on').textContent).toBe('Make it two-way');
      expect(screen.getByTestId('ms-talks-confirm-off').textContent).toBe('Turn it off both ways');
      fireEvent.click(screen.getByTestId(button));
      const draft = onDraft.mock.calls[0][0] as TalksDraft;
      expect(draft.pairs.writer).toBe(state);
      expect(draft.confirmOneWay).toBe(true);
      expect(talksChanges(ONE_WAY, draft)).toEqual({
        pairs: { [state]: ['writer'] },
        confirmOneWay: true,
      });
      view.unmount();
    }
  });

  it('a config switch takes the same confirm', () => {
    const input = adminTalksInput(
      adminAgent({
        talks: {
          state: 'config',
          reason:
            "Other agents can't ask it (agents.research_bot.delegation.askable is false), but it can ask them.",
        },
      }),
      adminOptions(),
    );
    const onDraft = jest.fn();
    render(<Harness input={input} onDraft={onDraft} />);
    expect(switchBox()).toHaveAttribute('aria-checked', 'mixed');
    expect(describedText(switchBox())).toContain('askable is false');
    fireEvent.click(switchBox());
    expect(screen.getByTestId('ms-talks-confirm-on').textContent).toBe('Turn it on both ways');
    fireEvent.click(screen.getByTestId('ms-talks-confirm-cancel'));
    expect(onDraft).not.toHaveBeenCalled();
    fireEvent.click(switchBox());
    fireEvent.click(screen.getByTestId('ms-talks-confirm-off'));
    const draft = onDraft.mock.calls[0][0] as TalksDraft;
    expect(talksChanges(input, draft)).toEqual({ talks: false, confirmOneWay: true });
  });

  it("with delegation unavailable the controls are read-only and the gateway's reason shows", () => {
    const reason = 'Agents can ask each other only on the pi-session route (routing.mode).';
    const input = adminTalksInput(
      adminAgent(),
      adminOptions({ delegationAvailable: { ok: false, reason } }),
    );
    const onDraft = jest.fn();
    render(<Harness input={input} onDraft={onDraft} />);
    expect(screen.getByTestId('ms-talks-unavailable').textContent).toBe(reason);
    for (const box of [switchBox(), pairBox('default'), pairBox('writer')]) {
      expect(box).toBeDisabled();
      expect(describedText(box)).toBe(reason);
      fireEvent.click(box);
    }
    expect(onDraft).not.toHaveBeenCalled();
  });

  it('switch off disables the pair rows with a reason', () => {
    render(<Harness input={adminTalksInput(adminAgent(), adminOptions())} />);
    fireEvent.click(switchBox());
    expect(switchBox()).toHaveAttribute('aria-checked', 'false');
    for (const id of ['default', 'writer']) {
      expect(pairBox(id)).toBeDisabled();
      expect(pairBox(id)).toHaveAttribute('aria-checked', 'false');
      expect(describedText(pairBox(id))).toBe(
        'Turn on Talks to my other agents to choose who it talks with.',
      );
    }
  });

  it('says where it is turned off that the agent leaves the other lists and turning back on restores nothing', () => {
    render(<Harness input={adminTalksInput(adminAgent(), adminOptions())} />);
    expect(describedText(switchBox())).toBe(
      "Turning this off takes this agent out of every other agent's list. Turning it back on doesn't restore your earlier choices. It then talks with every agent whose switch is on.",
    );
  });

  it('turning the switch back on shows the not-remembered note before Save', () => {
    const input = adminTalksInput(
      adminAgent({
        talks: { state: 'off' },
        pairView: [
          { id: 'default', name: 'MindStone', state: 'off' },
          { id: 'writer', name: 'Writer', state: 'off' },
        ],
      }),
      adminOptions(),
    );
    const onDraft = jest.fn();
    render(<Harness input={input} onDraft={onDraft} />);
    expect(screen.queryByTestId('ms-talks-on-note')).toBeNull();
    fireEvent.click(switchBox());
    expect(screen.queryByTestId('ms-talks-on-note')?.textContent).toBe(
      "Pairs you turned off before the switch went off aren't remembered. When you save, this agent talks with every agent whose switch is on. You can turn single pairs off below.",
    );
    expect(pairBox('writer')).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(pairBox('writer'));
    const draft = onDraft.mock.calls.at(-1)[0] as TalksDraft;
    expect(talksChanges(input, draft)).toEqual({ talks: true, pairs: { off: ['writer'] } });
  });

  it("a one-way pair set by the install's list or an agent's own switch can't change here, and says where", () => {
    const input = adminTalksInput(
      adminAgent({
        pairView: [
          {
            id: 'default',
            name: 'MindStone',
            state: 'one-way',
            reason: "routing.delegation.agents doesn't name default, so research_bot can't ask it.",
            reasonCode: 'install_list',
          },
          {
            id: 'writer',
            name: 'Writer',
            state: 'one-way',
            reason: "agents.writer.delegation.askable is false, so research_bot can't ask writer.",
            reasonCode: 'not_askable',
          },
        ],
      }),
      adminOptions(),
    );
    const onDraft = jest.fn();
    render(<Harness input={input} onDraft={onDraft} />);
    expect(pairBox('default')).toBeDisabled();
    expect(describedText(pairBox('default'))).toContain(
      "The install's list of agents that can be asked sets this. Change it on the settings page.",
    );
    expect(pairBox('writer')).toBeDisabled();
    expect(describedText(pairBox('writer'))).toContain(
      "Writer's own switch sets this. Change it with the Talks to my other agents switch on Writer's page.",
    );
    fireEvent.click(pairBox('default'));
    fireEvent.click(pairBox('writer'));
    expect(screen.queryByTestId('ms-talks-confirm')).toBeNull();
    expect(onDraft).not.toHaveBeenCalled();
  });

  it("the Admin manages a User's setting: shown read-only with the reason", () => {
    const own = userAgents();
    const managed = userAgent({ talksAvailable: { ok: true, code: 'policy' } });
    render(<Harness input={userTalksInput(managed, own)} scope="user" />);
    expect(screen.getByTestId('ms-talks-unavailable').textContent).toBe(
      'Your administrator manages this setting.',
    );
    expect(switchBox()).toBeDisabled();
    expect(switchBox()).toHaveAttribute('aria-checked', 'true');
    expect(pairBox('ua-bbbbbbbbbbbb')).toBeDisabled();
  });

  it('a pair name with markup or hidden characters shows as plain text', () => {
    const input = adminTalksInput(
      adminAgent({ pairView: [{ id: 'x', name: '<b>Bold</b>‮bot', state: 'on' }] }),
      adminOptions(),
    );
    render(<Harness input={input} />);
    expect(pairBox('x').querySelector('b')).toBeNull();
    expect(pairBox('x').textContent).toContain('<b>Bold</b>');
    expect(pairBox('x').textContent).not.toContain('‮');
  });

  it("Admin scope: the off note stays while the switch is off and never says the User scope's words", () => {
    render(<Harness input={adminTalksInput(adminAgent(), adminOptions())} />);
    expect(describedText(switchBox())).toBe(ADMIN_OFF_NOTE);
    fireEvent.click(switchBox());
    expect(switchBox()).toHaveAttribute('aria-checked', 'false');
    expect(describedText(switchBox())).toBe(ADMIN_OFF_NOTE);
    expect(document.body.textContent).not.toContain(USER_OFF_NOTE);
  });

  it('User scope: off only pauses asking, and turning it back on brings back the saved pair choices', () => {
    const own = userAgents();
    const paused = userAgent({
      talks: false,
      talksWith: [],
      talksOffWith: ['ua-cccccccccccc'],
    });
    const input = userTalksInput(paused, own);
    const onDraft = jest.fn();
    render(<Harness input={input} scope="user" onDraft={onDraft} />);
    expect(describedText(switchBox())).toBe(USER_OFF_NOTE);
    expect(document.body.textContent).not.toContain(ADMIN_OFF_NOTE);
    fireEvent.click(switchBox());
    expect(screen.queryByTestId('ms-talks-on-note')).toBeNull();
    expect(document.body.textContent).not.toContain("aren't remembered");
    expect(describedText(switchBox())).toBe(USER_OFF_NOTE);
    expect(pairBox('ua-bbbbbbbbbbbb')).toHaveAttribute('aria-checked', 'true');
    expect(pairBox('ua-cccccccccccc')).toHaveAttribute('aria-checked', 'false');
    const draft = onDraft.mock.calls.at(-1)[0] as TalksDraft;
    expect(talksChanges(input, draft)).toEqual({ talks: true });
  });

  it('User scope: turning the switch off and on again sends no pairs', () => {
    const own = userAgents();
    const input = userTalksInput(own[0], own);
    const onDraft = jest.fn();
    render(<Harness input={input} scope="user" onDraft={onDraft} />);
    fireEvent.click(switchBox());
    expect(describedText(switchBox())).toBe(USER_OFF_NOTE);
    fireEvent.click(switchBox());
    expect(pairBox('ua-bbbbbbbbbbbb')).toHaveAttribute('aria-checked', 'true');
    expect(pairBox('ua-cccccccccccc')).toHaveAttribute('aria-checked', 'false');
    const draft = onDraft.mock.calls.at(-1)[0] as TalksDraft;
    expect(talksChanges(input, draft)).toEqual({});
  });

  it('a new agent, or one switched back on, says pairs with agents whose switch is off stay off', () => {
    const view = render(<Harness input={adminNewTalksInput(adminOptions())} />);
    expect(screen.queryByTestId('ms-talks-others-off-note')?.textContent).toBe(OTHERS_OFF_NOTE);
    view.unmount();
    render(
      <Harness
        input={adminTalksInput(
          adminAgent({
            talks: { state: 'off' },
            pairView: [{ id: 'writer', name: 'Writer', state: 'off' }],
          }),
          adminOptions(),
        )}
      />,
    );
    expect(screen.queryByTestId('ms-talks-others-off-note')).toBeNull();
    fireEvent.click(switchBox());
    expect(screen.queryByTestId('ms-talks-others-off-note')?.textContent).toBe(OTHERS_OFF_NOTE);
  });

  it('every aria-describedby in the control names an element that is shown', () => {
    const own = userAgents();
    const cases: [TalksInput, AgentsScope, number][] = [
      [adminTalksInput(adminAgent(), adminOptions()), 'admin', 1],
      [adminTalksInput(adminAgent({ talks: { state: 'off' } }), adminOptions()), 'admin', 1],
      [
        adminTalksInput(
          adminAgent({ talks: { state: 'config', reason: 'Set in config.' } }),
          adminOptions(),
        ),
        'admin',
        0,
      ],
      [userTalksInput(userAgent({ talks: false, talksWith: [] }), own), 'user', 1],
      [
        adminTalksInput(
          adminAgent(),
          adminOptions({ delegationAvailable: { ok: false, reason: 'Off.' } }),
        ),
        'admin',
        0,
      ],
    ];
    for (const [input, scope, clicks] of cases) {
      const view = render(<Harness input={input} scope={scope} />);
      for (let i = 0; i <= clicks; i += 1) {
        for (const element of Array.from(document.querySelectorAll('[aria-describedby]'))) {
          for (const ref of (element.getAttribute('aria-describedby') ?? '')
            .split(' ')
            .filter(Boolean)) {
            expect([
              element.getAttribute('data-testid'),
              ref,
              document.getElementById(ref) !== null,
            ]).toEqual([element.getAttribute('data-testid'), ref, true]);
          }
        }
        if (i < clicks) fireEvent.click(switchBox());
      }
      view.unmount();
    }
  });

  it("a paused User agent's pair reads off when either side turned it off", () => {
    const [planner, researcher, writer] = userAgents();
    const own = [
      { ...planner, talks: false, talksWith: [], talksOffWith: [] },
      researcher,
      { ...writer, talksOffWith: ['ua-aaaaaaaaaaaa'] },
    ];
    expect(userTalksInput(own[0], own).pairs.map((pair) => [pair.id, pair.state])).toEqual([
      ['ua-bbbbbbbbbbbb', 'on'],
      ['ua-cccccccccccc', 'off'],
    ]);
  });

  it('a new agent with no other agents says nothing about their switches', () => {
    render(<Harness input={adminNewTalksInput(adminOptions({ agents: [] }))} />);
    expect(screen.queryByTestId('ms-talks-no-others')).not.toBeNull();
    expect(screen.queryByTestId('ms-talks-others-off-note')).toBeNull();
  });

  it("a new agent's pair with an agent whose own switch is off starts off, can't be turned on, and says why", () => {
    const input = adminNewTalksInput(adminOptions(), [
      adminAgent({ id: 'research_bot', name: 'Research bot', talks: { state: 'off' } }),
      adminAgent({ id: 'default', name: 'MindStone', talks: { state: 'on' } }),
    ]);
    const onDraft = jest.fn();
    render(<Harness input={input} onDraft={onDraft} />);
    expect(pairBox('default')).toHaveAttribute('aria-checked', 'true');
    expect(pairBox('research_bot')).toHaveAttribute('aria-checked', 'false');
    expect(pairBox('research_bot')).toBeDisabled();
    expect(describedText(pairBox('research_bot'))).toContain(
      "Research bot's own switch is off, so this pair stays off until that switch is on.",
    );
    fireEvent.click(pairBox('research_bot'));
    expect(onDraft).not.toHaveBeenCalled();
    expect(talksForCreate(input, draftFromInput(input))).toEqual({ talks: true });
  });
});
