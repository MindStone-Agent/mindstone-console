import { isMindStoneAgentModel, MINDSTONE_ENDPOINT_NAME } from '../src/mindstone';

describe('isMindStoneAgentModel (console #263)', () => {
  it("a configured agent's id on the MindStone endpoint", () => {
    expect(isMindStoneAgentModel(MINDSTONE_ENDPOINT_NAME, 'mindstone/scout')).toBe(true);
    expect(isMindStoneAgentModel('MindStone', 'mindstone/default')).toBe(true);
  });

  it("a User agent's ua- id, as configured agents are", () => {
    expect(isMindStoneAgentModel('MindStone', 'mindstone/ua-abc123def456')).toBe(true);
  });

  it("the gateway's own title and summary models are never a chat's model", () => {
    expect(isMindStoneAgentModel('MindStone', 'mindstone/title')).toBe(false);
    expect(isMindStoneAgentModel('MindStone', 'mindstone/summary')).toBe(false);
  });

  it('only on the MindStone endpoint', () => {
    expect(isMindStoneAgentModel('OpenRouter', 'mindstone/scout')).toBe(false);
    expect(isMindStoneAgentModel('mindstone', 'mindstone/scout')).toBe(false);
    expect(isMindStoneAgentModel(undefined, 'mindstone/scout')).toBe(false);
  });

  it("only a whole mindstone/<id> by the gateway's id rule", () => {
    for (const model of [
      'scout',
      'gpt-4o',
      'mindstone/',
      'mindstone/a b',
      'mindstone//scout',
      'mindstone/scout/x',
      ' mindstone/scout',
      'Mindstone/scout',
      'mindstone/scout\n',
      undefined,
      null,
      '',
    ]) {
      expect(isMindStoneAgentModel('MindStone', model)).toBe(false);
    }
  });
});
