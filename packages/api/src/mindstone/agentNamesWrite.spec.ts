/**
 * Which admin proxy answers clear the model-names route's kept answer (console #250): a successful
 * create, change or removal of a configured agent, and nothing else.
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
});
