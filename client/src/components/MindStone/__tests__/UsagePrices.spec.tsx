/**
 * The price table on the admin Usage page (MindStone-Agent #323), against a stand-in for the gateway:
 * GET /admin/usage/models (models seen), and the table's own route, GET /admin/usage/prices (the table,
 * unmasked, and its etag) and PUT /admin/usage/prices, which takes the whole table and refuses a stale
 * etag with 412.
 */
import { join } from 'path';
import { readFileSync } from 'fs';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import english from '~/locales/en/translation.json';
import UsagePrices from '../UsagePrices';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));

type Price = Record<string, unknown>;
let stored: Price[];
let etag: string;
let staleOnce: boolean;
let refusal: { status: number; data: unknown } | null;
/** When set, every GET is refused by the per-user limit (429). */
let limited = false;
const patches: { url: string; body: { prices: Price[] } }[] = [];

const mockGet = jest.fn(async (url: string) => {
  if (limited) throw { response: { status: 429, data: 'Too Many Requests' } };
  if (url === '/api/mindstone-usage/models') {
    return {
      ok: true,
      models: [
        { model: 'ollama/qwen3', calls: 40, price: null, pricing: 'unpriced' },
        {
          model: 'openai/gpt-5',
          calls: 12,
          price: stored.find((p) => p.model === 'openai/gpt-5') ?? null,
          pricing: 'priced',
        },
      ],
    };
  }
  if (url === '/api/mindstone/admin/usage/prices') return { ok: true, prices: stored, etag };
  throw new Error(`unexpected GET ${url}`);
});
const mockPut = jest.fn(async (url: string, body: { prices: Price[] }) => {
  patches.push({ url, body });
  if (refusal) throw { response: refusal };
  if (staleOnce) {
    staleOnce = false;
    etag = '"e2"';
    throw { response: { status: 412, data: { ok: false, error: 'the config changed' } } };
  }
  stored = body.prices;
  etag = `"e${patches.length + 2}"`;
  return { ok: true };
});

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  request: {
    get: (url: string) => mockGet(url),
    put: (url: string, body: { prices: Price[] }) => mockPut(url, body),
  },
}));

const GPT: Price = {
  model: 'openai/gpt-5',
  input: 1.25,
  output: 10,
  source: 'openai.com/pricing',
  asOf: '2026-11-01',
};
const onSaved = jest.fn();

beforeEach(() => {
  stored = [GPT];
  etag = '"e1"';
  staleOnce = false;
  refusal = null;
  limited = false;
  patches.length = 0;
  onSaved.mockClear();
});

function rowOf(model: string) {
  return screen.getByText(model).closest('tr') as HTMLElement;
}

it('every key it uses is in the English translations', () => {
  const source = readFileSync(join(__dirname, '../UsagePrices.tsx'), 'utf8');
  for (const key of new Set(source.match(/com_mindstone_[a-z0-9_]+/g)))
    expect(english).toHaveProperty(key);
});

it('lists the unpriced first, shown as unpriced, and a priced model with its source and date', async () => {
  render(<UsagePrices onSaved={onSaved} />);
  const table = await screen.findByTestId('ms-prices-table');
  const rows = within(table).getAllByRole('row').slice(1);
  expect(rows[0]).toHaveTextContent('ollama/qwen3');
  expect(rows[0]).toHaveTextContent('com_mindstone_usage_unpriced');
  expect(rows[1]).toHaveTextContent('openai/gpt-5');
  expect(rows[1]).toHaveTextContent('com_mindstone_prices_from:openai.com/pricing|2026-11-01');
});

it('prices an unpriced model: the whole table is saved against the etag it was read with, and the report reloads', async () => {
  render(<UsagePrices onSaved={onSaved} />);
  await screen.findByTestId('ms-prices-table');
  fireEvent.click(screen.getByTestId('ms-prices-edit-ollama/qwen3'));
  const form = screen.getByTestId('ms-prices-form');
  fireEvent.change(within(form).getByLabelText('com_mindstone_prices_input'), {
    target: { value: '0' },
  });
  fireEvent.change(within(form).getByLabelText('com_mindstone_prices_output'), {
    target: { value: '0.5' },
  });
  fireEvent.change(within(form).getByLabelText('com_mindstone_prices_source'), {
    target: { value: 'our GPU cost' },
  });
  fireEvent.click(within(form).getByLabelText('com_mindstone_prices_reference_label'));
  fireEvent.click(screen.getByTestId('ms-prices-save'));
  await waitFor(() => expect(patches).toHaveLength(1));
  expect(patches[0].url).toBe('/api/mindstone/admin/usage/prices?ifMatch=%22e1%22');
  expect(patches[0].body.prices).toEqual([
    GPT,
    {
      model: 'ollama/qwen3',
      input: 0,
      output: 0.5,
      source: 'our GPU cost',
      asOf: new Date().toISOString().slice(0, 10),
      referencePrice: true,
    },
  ]);
  expect(await screen.findByTestId('ms-prices-result')).toHaveTextContent(
    'com_mindstone_prices_saved:ollama/qwen3',
  );
  expect(onSaved).toHaveBeenCalled();
});

it('a bad price is not sent, and says what is wrong', async () => {
  render(<UsagePrices onSaved={onSaved} />);
  await screen.findByTestId('ms-prices-table');
  fireEvent.click(screen.getByTestId('ms-prices-edit-ollama/qwen3'));
  fireEvent.click(screen.getByTestId('ms-prices-save'));
  const problems = await screen.findByTestId('ms-prices-problems');
  expect(problems).toHaveTextContent('com_mindstone_prices_bad_input');
  expect(problems).toHaveTextContent('com_mindstone_prices_bad_source');
  expect(patches).toHaveLength(0);
});

it('a table changed elsewhere is refused (412), read again, and the next save uses the new etag', async () => {
  staleOnce = true;
  render(<UsagePrices onSaved={onSaved} />);
  await screen.findByTestId('ms-prices-table');
  fireEvent.click(screen.getByTestId('ms-prices-edit-openai/gpt-5'));
  fireEvent.change(
    within(screen.getByTestId('ms-prices-form')).getByLabelText('com_mindstone_prices_output'),
    { target: { value: '12' } },
  );
  fireEvent.click(screen.getByTestId('ms-prices-save'));
  expect(await screen.findByTestId('ms-prices-result')).toHaveTextContent(
    'com_mindstone_prices_stale',
  );
  expect(onSaved).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(
      mockGet.mock.calls.filter(([u]) => u === '/api/mindstone/admin/usage/prices').length,
    ).toBe(2),
  );
  fireEvent.click(screen.getByTestId('ms-prices-save'));
  await waitFor(() => expect(patches).toHaveLength(2));
  expect(patches[1].url).toBe('/api/mindstone/admin/usage/prices?ifMatch=%22e2%22');
  expect(patches[1].body.prices).toEqual([{ ...GPT, output: 12 }]);
});

it('removes a price: the model is unpriced again', async () => {
  render(<UsagePrices onSaved={onSaved} />);
  await screen.findByTestId('ms-prices-table');
  fireEvent.click(screen.getByTestId('ms-prices-edit-openai/gpt-5'));
  fireEvent.click(screen.getByTestId('ms-prices-remove'));
  await waitFor(() => expect(patches).toHaveLength(1));
  expect(patches[0].body.prices).toEqual([]);
  await waitFor(() =>
    expect(rowOf('openai/gpt-5')).toHaveTextContent('com_mindstone_usage_unpriced'),
  );
});

it("a refused save shows the gateway's reasons in its own words (422 errors), and nothing is saved", async () => {
  refusal = {
    status: 422,
    data: {
      ok: false,
      error: "the price table doesn't validate",
      errors: [
        { error: 'usage.prices[0].source: a price source is a citation; remove the credential' },
      ],
    },
  };
  render(<UsagePrices onSaved={onSaved} />);
  await screen.findByTestId('ms-prices-table');
  fireEvent.click(screen.getByTestId('ms-prices-edit-openai/gpt-5'));
  fireEvent.change(
    within(screen.getByTestId('ms-prices-form')).getByLabelText('com_mindstone_prices_source'),
    { target: { value: 'https://x.example/p?api_key=abc' } },
  );
  fireEvent.click(screen.getByTestId('ms-prices-save'));
  const result = await screen.findByTestId('ms-prices-result');
  expect(result).toHaveTextContent(
    "com_mindstone_prices_not_saved the price table doesn't validate",
  );
  expect(screen.getByTestId('ms-prices-result-details')).toHaveTextContent(
    'usage.prices[0].source: a price source is a citation; remove the credential',
  );
  expect(stored).toEqual([GPT]);
  expect(onSaved).not.toHaveBeenCalled();
  expect(screen.getByTestId('ms-prices-form')).toBeInTheDocument();
});

it('a save the Console refuses for want of permission (403) says so', async () => {
  refusal = { status: 403, data: { message: 'Forbidden' } };
  render(<UsagePrices onSaved={onSaved} />);
  await screen.findByTestId('ms-prices-table');
  fireEvent.click(screen.getByTestId('ms-prices-edit-openai/gpt-5'));
  fireEvent.click(screen.getByTestId('ms-prices-save'));
  expect(await screen.findByTestId('ms-prices-result')).toHaveTextContent(
    'com_mindstone_prices_forbidden',
  );
  expect(screen.queryByTestId('ms-prices-result-details')).not.toBeInTheDocument();
});

it('a read refused by the limit keeps the table on screen and says the limit, never an empty table', async () => {
  render(<UsagePrices onSaved={onSaved} />);
  await screen.findByTestId('ms-prices-table');
  fireEvent.click(screen.getByTestId('ms-prices-edit-ollama/qwen3'));
  const form = screen.getByTestId('ms-prices-form');
  fireEvent.change(within(form).getByLabelText('com_mindstone_prices_input'), {
    target: { value: '0' },
  });
  fireEvent.change(within(form).getByLabelText('com_mindstone_prices_output'), {
    target: { value: '0.5' },
  });
  fireEvent.change(within(form).getByLabelText('com_mindstone_prices_source'), {
    target: { value: 'our GPU cost' },
  });
  // The save is answered; the read after it is refused.
  limited = true;
  fireEvent.click(screen.getByTestId('ms-prices-save'));
  expect(await screen.findByTestId('ms-prices-error')).toHaveTextContent(
    'com_mindstone_usage_rate_limited',
  );
  const rows = within(screen.getByTestId('ms-prices-table')).getAllByRole('row').slice(1);
  expect(rows).toHaveLength(2);
});
