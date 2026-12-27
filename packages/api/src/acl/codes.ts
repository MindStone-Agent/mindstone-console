/** Stable codes a failed permission update answers with; the share dialog maps them to its messages. */
export const PRINCIPAL_PREPARATION_FAILED = 'PRINCIPAL_PREPARATION_FAILED';
export const DIRECTORY_VERIFICATION_UNAVAILABLE = 'DIRECTORY_VERIFICATION_UNAVAILABLE';

const APPROVED_ERROR_CODES = new Set([
  PRINCIPAL_PREPARATION_FAILED,
  DIRECTORY_VERIFICATION_UNAVAILABLE,
]);

/** The approved machine-readable code of a failed permission update, for the HTTP error body. */
export const permissionErrorCode = (error: unknown): { code: string } | undefined => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && APPROVED_ERROR_CODES.has(code) ? { code } : undefined;
};
