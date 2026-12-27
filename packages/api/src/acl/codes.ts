/** Stable codes a failed permission update answers with; the share dialog maps them to its messages. */
export const PRINCIPAL_NOT_FOUND = 'PRINCIPAL_NOT_FOUND';
export const PRINCIPAL_PREPARATION_FAILED = 'PRINCIPAL_PREPARATION_FAILED';
export const DIRECTORY_VERIFICATION_UNAVAILABLE = 'DIRECTORY_VERIFICATION_UNAVAILABLE';

const APPROVED_ERROR_CODES = new Set([
  PRINCIPAL_NOT_FOUND,
  PRINCIPAL_PREPARATION_FAILED,
  DIRECTORY_VERIFICATION_UNAVAILABLE,
]);
const PRINCIPAL_TYPES = new Set(['user', 'group', 'role']);

/**
 * The approved machine-readable code of a failed permission update, for the HTTP error body. A
 * refusal for a principal that doesn't exist also names that principal's type, which the caller
 * sent; nothing else about the principal is answered.
 */
export const permissionErrorCode = (
  error: unknown,
): { code: string; principalType?: string } | undefined => {
  const { code, principalType } =
    (error as { code?: unknown; principalType?: unknown } | null) ?? {};
  if (typeof code !== 'string' || !APPROVED_ERROR_CODES.has(code)) {
    return undefined;
  }
  return code === PRINCIPAL_NOT_FOUND &&
    typeof principalType === 'string' &&
    PRINCIPAL_TYPES.has(principalType)
    ? { code, principalType }
    : { code };
};
