/**
 * The plan tool on the Settings page (MindStone-Agent #342 item 3): `todo`, which the owner's turns have by
 * default. The switch turns it off for every turn, or on again; neither needs advanced settings, because the
 * tool touches nothing outside its conversation. Saved against the etag Settings read the config with, so a
 * change made elsewhere since is refused as stale.
 */
import { useState } from 'react';
import { request } from 'librechat-data-provider';
import { refusalReason } from './AdvancedRetry';
import { visibleText } from './visibleText';
import { useLocalize } from '~/hooks';

const BASE = '/api/mindstone/admin';
const card = 'rounded-xl border border-border-medium bg-surface-primary p-4';

export function planToolOn(config: Record<string, unknown> | null): boolean {
  const tools = config?.tools as { todo?: { enabled?: unknown } } | undefined;
  return tools?.todo?.enabled !== false;
}

function statusOf(error: unknown): number | undefined {
  return (error as { response?: { status?: number } })?.response?.status;
}

export default function PlanTool({
  config,
  etag,
  onSaved,
}: {
  config: Record<string, unknown> | null;
  etag: string | null;
  onSaved: () => void | Promise<void>;
}) {
  const localize = useLocalize();
  const on = planToolOn(config);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  const save = async (enabled: boolean) => {
    setSaving(true);
    setResult(null);
    try {
      const query = etag ? `?ifMatch=${encodeURIComponent(etag)}` : '';
      await request.patch(`${BASE}/config/tools${query}`, { todo: { enabled } });
      setResult({
        ok: true,
        text: localize(
          enabled ? 'com_mindstone_plan_tool_turned_on' : 'com_mindstone_plan_tool_turned_off',
        ),
      });
      await onSaved();
    } catch (error) {
      const reason = refusalReason(error);
      const text =
        statusOf(error) === 412
          ? localize('com_mindstone_stale_save')
          : `${localize('com_mindstone_not_saved')}${reason ? ` ${visibleText(reason)}` : ''}`;
      setResult({ ok: false, text });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={card} aria-labelledby="ms-plan-tool-title" data-testid="ms-plan-tool">
      <h2 id="ms-plan-tool-title" className="mb-1 text-lg font-medium">
        {localize('com_mindstone_plan_tool_title')}
      </h2>
      <p className="mb-2 text-sm text-text-secondary">{localize('com_mindstone_plan_tool_hint')}</p>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          role="switch"
          checked={on}
          disabled={saving || config === null}
          onChange={(event) => void save(event.target.checked)}
          data-testid="ms-plan-tool-switch"
        />
        {localize('com_mindstone_plan_tool_switch')}
      </label>
      {/* Two live regions that stay mounted: a region that changes its role isn't announced reliably. */}
      <div className="mt-2 text-sm" data-testid="ms-plan-tool-result">
        <p role="status" className="text-status-success">
          {result?.ok ? result.text : ''}
        </p>
        <p role="alert" className="text-status-error">
          {result && !result.ok ? result.text : ''}
        </p>
      </div>
    </section>
  );
}
