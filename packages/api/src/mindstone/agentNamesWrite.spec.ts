/**
 * Which admin proxy answers clear the model-names route's kept answer: a successful create, change
 * or removal of a configured agent (console #250), an approved agent name change (MindStone-Agent
 * #543) and a saved agent description (`PATCH config/agents`), and nothing else.
 */
import { agentWriteChangesNames } from './agentNamesWrite';

describe('agentWriteChangesNames', () => {
  it('a successful create, change or removal of an agent changes the names', () => {
    expect(agentWriteChangesNames({ method: 'POST', path: 'agents', status: 201 })).toBe(true);
    expect(agentWriteChangesNames({ method: 'POST', path: 'agents', status: 200 })).toBe(true);
    expect(
      agentWriteChangesNames({ method: 'PATCH', path: 'agents/research_bot', status: 200 }),
    ).toBe(true);
    expect(
      agentWriteChangesNames({ method: 'DELETE', path: 'agents/research_bot', status: 204 }),
    ).toBe(true);
  });

  it('a refused or failed write changes nothing', () => {
    for (const status of [400, 403, 404, 409, 412, 422, 500, 502, 199, 300]) {
      expect([status, agentWriteChangesNames({ method: 'POST', path: 'agents', status })]).toEqual([
        status,
        false,
      ]);
      expect([
        status,
        agentWriteChangesNames({ method: 'PATCH', path: 'agents/research_bot', status }),
      ]).toEqual([status, false]);
      expect([
        status,
        agentWriteChangesNames({ method: 'DELETE', path: 'agents/research_bot', status }),
      ]).toEqual([status, false]);
    }
  });

  it('a read changes nothing', () => {
    for (const path of ['agents', 'agents/options', 'agents/research_bot']) {
      expect([path, agentWriteChangesNames({ method: 'GET', path, status: 200 })]).toEqual([
        path,
        false,
      ]);
    }
  });

  it('a write to any other admin path changes nothing', () => {
    const others: Array<[string, string]> = [
      ['PATCH', 'config/routing'],
      ['POST', 'personas'],
      ['PATCH', 'personas/analyst'],
      ['POST', 'agents/research_bot'],
      ['PATCH', 'agents'],
      ['DELETE', 'agents'],
      ['PATCH', 'agents/research_bot/extra'],
      ['POST', 'agentsx'],
    ];
    for (const [method, path] of others) {
      expect([method, path, agentWriteChangesNames({ method, path, status: 200 })]).toEqual([
        method,
        path,
        false,
      ]);
    }
  });

  const APPROVE = 'approvals/0b6f4c1e-2d3a-4f5b-8c7d-9e0f1a2b3c4d/approve';
  const REJECT = 'approvals/0b6f4c1e-2d3a-4f5b-8c7d-9e0f1a2b3c4d/reject';
  const RENAMED = {
    ok: true,
    result: { outcome: 'approved', kind: 'agent_rename', agentId: 'beta', name: 'Wren' },
  };

  it('an approved agent name change changes the names', () => {
    expect(
      agentWriteChangesNames({ method: 'POST', path: APPROVE, status: 200, body: RENAMED }),
    ).toBe(true);
  });

  it('an approval of another kind changes nothing', () => {
    for (const kind of ['workflow_create', 'skill_install', 'persona_create', 'Agent_rename', '']) {
      const body = { ok: true, result: { outcome: 'approved', kind } };
      expect([
        kind,
        agentWriteChangesNames({ method: 'POST', path: APPROVE, status: 200, body }),
      ]).toEqual([kind, false]);
    }
    for (const body of [{ ok: true }, { ok: true, result: null }, { kind: 'agent_rename' }]) {
      expect([
        body,
        agentWriteChangesNames({ method: 'POST', path: APPROVE, status: 200, body }),
      ]).toEqual([body, false]);
    }
  });

  it('a rejected decision changes nothing', () => {
    expect(
      agentWriteChangesNames({ method: 'POST', path: REJECT, status: 200, body: RENAMED }),
    ).toBe(false);
  });

  it('a refused or failed approve changes nothing', () => {
    for (const status of [400, 403, 404, 409, 412, 422, 500, 502]) {
      expect([
        status,
        agentWriteChangesNames({ method: 'POST', path: APPROVE, status, body: RENAMED }),
      ]).toEqual([status, false]);
    }
  });

  it('an approve answer that is not a JSON object changes nothing', () => {
    for (const body of [undefined, null, 'agent_rename', 42, true, ['agent_rename']]) {
      expect([
        body,
        agentWriteChangesNames({ method: 'POST', path: APPROVE, status: 200, body }),
      ]).toEqual([body, false]);
    }
  });

  it('a saved agent description changes the descriptions', () => {
    expect(agentWriteChangesNames({ method: 'PATCH', path: 'config/agents', status: 200 })).toBe(
      true,
    );
  });

  it('a refused description save changes nothing', () => {
    for (const status of [400, 403, 409, 412, 422, 500]) {
      expect([
        status,
        agentWriteChangesNames({ method: 'PATCH', path: 'config/agents', status }),
      ]).toEqual([status, false]);
    }
  });

  it('a change to any other config section changes nothing', () => {
    for (const path of ['config/routing', 'config/channels', 'config/agentsx', 'config/Agents']) {
      expect([path, agentWriteChangesNames({ method: 'PATCH', path, status: 200 })]).toEqual([
        path,
        false,
      ]);
    }
    for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
      expect([
        method,
        agentWriteChangesNames({ method, path: 'config/agents', status: 200 }),
      ]).toEqual([method, false]);
    }
  });
});
