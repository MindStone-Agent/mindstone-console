/**
 * MindStone Console #160: why an account may not use the API right now, for auth paths that live in
 * this package (agent API keys, remote-agent OIDC). The Console's own strategies use
 * api/server/services/MindStone/accountState.js; the codes and words are the same.
 */
export type AccountRefusal = {
  code: 'account_disabled' | 'password_change_required';
  message: string;
};

export function accountRefusal(
  user:
    | { disabledAt?: Date | string | null; mustChangePassword?: boolean | null }
    | null
    | undefined,
): AccountRefusal | null {
  if (user?.disabledAt != null) {
    return {
      code: 'account_disabled',
      message: 'This account is disabled. Ask your Admin to enable it.',
    };
  }
  if (user?.mustChangePassword === true) {
    return {
      code: 'password_change_required',
      message: 'Change your temporary password to continue.',
    };
  }
  return null;
}
