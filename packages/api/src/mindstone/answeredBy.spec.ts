/**
 * Who answered a reply (console #250): the rule the model-names route gives a User, made from the
 * ids their own model list gave on that request, and nothing else.
 */
import { MINDSTONE_ANSWERED_OTHERWISE, answeredByFor } from './answeredBy';

describe('answeredByFor', () => {
  it("a User's rule lists only the agent ids in their own list, and names default for any other", () => {
    const ids = new Set(['mindstone/default', 'mindstone/analyst', 'provider/model-x']);
    expect(answeredByFor({ isAdmin: false, ids })).toEqual({
      otherwise: 'mindstone/default',
      listed: ['mindstone/default', 'mindstone/analyst'],
    });
    expect(MINDSTONE_ANSWERED_OTHERWISE).toBe('mindstone/default');
  });

  it('only ids by the names rule are listed: a malformed id is not repeated back', () => {
    const ids = [
      'mindstone/ok_1.v2-x',
      'mindstone/../evil',
      'mindstone/',
      'mindstone/a b',
      'Mindstone/upper',
      'mindstone/ua-a1b2c3d4e5f6',
      'xmindstone/default',
    ];
    expect(answeredByFor({ isAdmin: false, ids })?.listed).toEqual([
      'mindstone/ok_1.v2-x',
      'mindstone/ua-a1b2c3d4e5f6',
    ]);
  });

  it('the Admin short-cut gives no rule', () => {
    expect(answeredByFor({ isAdmin: true, ids: ['mindstone/default'] })).toBeUndefined();
    expect(answeredByFor({ isAdmin: true, ids: undefined })).toBeUndefined();
  });

  it("a list that couldn't be read gives no rule, never an empty one", () => {
    expect(answeredByFor({ isAdmin: false, ids: undefined })).toBeUndefined();
  });

  it('nothing is kept from one call to the next: each rule is made from its own ids', () => {
    const first = answeredByFor({
      isAdmin: false,
      ids: ['mindstone/default', 'mindstone/analyst'],
    });
    const second = answeredByFor({ isAdmin: false, ids: ['mindstone/default'] });
    expect(first?.listed).toEqual(['mindstone/default', 'mindstone/analyst']);
    expect(second?.listed).toEqual(['mindstone/default']);
    expect(second).not.toBe(first);
    const ids = ['mindstone/default'];
    const rule = answeredByFor({ isAdmin: false, ids });
    rule?.listed.push('mindstone/ops');
    expect(ids).toEqual(['mindstone/default']);
    expect(answeredByFor({ isAdmin: false, ids })?.listed).toEqual(['mindstone/default']);
  });
});
