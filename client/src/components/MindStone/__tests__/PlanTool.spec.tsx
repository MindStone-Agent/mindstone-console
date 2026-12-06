/**
 * The plan tool's switch on Settings (MindStone-Agent #342 item 3): off and on again both save with no
 * advanced settings, against the etag Settings read the config with; a change made elsewhere since is a
 * 412, shown as stale; a refusal shows the gateway's words.
 */
import { join } from 'path';
import { readFileSync } from 'fs';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PlanTool, { planToolOn } from '../PlanTool';
import english from '~/locales/en/translation.json';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

type Json = Record<string, unknown>;
let gatewayEtag: string;
let refuse: { status: number; data: Json } | null;
const mockPatch = jest.fn(async (url: string, _body: Json) => {
  const ifMatch = new URL(url, 'http://x').searchParams.get('ifMatch');
  if (ifMatch !== null && ifMatch !== gatewayEtag)
    throw { response: { status: 412, data: { ok: false } } };
  if (refuse) throw { response: refuse };
  return { ok: true };
});
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: { patch: (url: string, body: Json) => mockPatch(url, body) },
}));

const onSaved = jest.fn(async () => undefined);

beforeEach(() => {
  gatewayEtag = '"e1"';
  refuse = null;
  mockPatch.mockClear();
  onSaved.mockClear();
});

it('every key it uses is in the English translations', () => {
  const source = readFileSync(join(__dirname, '../PlanTool.tsx'), 'utf8');
  for (const key of new Set(source.match(/com_mindstone_[a-z0-9_]+/g)))
    expect(english).toHaveProperty(key);
});

it('on by default; off when the config says false', () => {
  expect(planToolOn({})).toBe(true);
  expect(planToolOn({ tools: { todo: {} } })).toBe(true);
  expect(planToolOn({ tools: { todo: { enabled: false } } })).toBe(false);
});

it('turns it off, against the etag Settings read', async () => {
  render(<PlanTool config={{}} etag={'"e1"'} onSaved={onSaved} />);
  expect(screen.getByTestId('ms-plan-tool-switch')).toBeChecked();
  fireEvent.click(screen.getByTestId('ms-plan-tool-switch'));
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent('com_mindstone_plan_tool_turned_off'),
  );
  expect(mockPatch).toHaveBeenCalledWith('/api/mindstone/admin/config/tools?ifMatch=%22e1%22', {
    todo: { enabled: false },
  });
  expect(onSaved).toHaveBeenCalledTimes(1);
});

it('turns it on again with no advanced-settings prompt', async () => {
  render(
    <PlanTool config={{ tools: { todo: { enabled: false } } }} etag={'"e1"'} onSaved={onSaved} />,
  );
  expect(screen.getByTestId('ms-plan-tool-switch')).not.toBeChecked();
  fireEvent.click(screen.getByTestId('ms-plan-tool-switch'));
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent('com_mindstone_plan_tool_turned_on'),
  );
  expect(mockPatch).toHaveBeenCalledWith('/api/mindstone/admin/config/tools?ifMatch=%22e1%22', {
    todo: { enabled: true },
  });
});

it('a change made elsewhere since is refused as stale', async () => {
  gatewayEtag = '"e2"';
  render(<PlanTool config={{}} etag={'"e1"'} onSaved={onSaved} />);
  fireEvent.click(screen.getByTestId('ms-plan-tool-switch'));
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent('com_mindstone_stale_save'),
  );
  expect(onSaved).not.toHaveBeenCalled();
});

it("a refusal shows the gateway's words", async () => {
  refuse = { status: 422, data: { ok: false, error: "the change doesn't validate" } };
  render(<PlanTool config={{}} etag={'"e1"'} onSaved={onSaved} />);
  fireEvent.click(screen.getByTestId('ms-plan-tool-switch'));
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent(
      "com_mindstone_not_saved the change doesn't validate",
    ),
  );
});
