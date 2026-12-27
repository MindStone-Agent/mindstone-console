import { logger } from '@librechat/data-schemas';

/** 250 MiB — default max file size for conversation imports */
export const DEFAULT_IMPORT_MAX_FILE_SIZE = 262144000;

/** Resolves the import file-size limit from the env var, falling back to the 250 MiB default */
export function resolveImportMaxFileSize(): number {
  const raw = process.env.CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES;
  if (!raw) {
    return DEFAULT_IMPORT_MAX_FILE_SIZE;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    logger.warn(
      `[imports] Invalid CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES="${raw}"; using default ${DEFAULT_IMPORT_MAX_FILE_SIZE}`,
    );
    return DEFAULT_IMPORT_MAX_FILE_SIZE;
  }
  /* multer accepts only a whole number of bytes, so a fractional value is floored. Below one
   * byte that would refuse every import, so it stops startup instead. */
  const bytes = Math.floor(parsed);
  if (bytes < 1) {
    throw new Error(
      `CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES="${raw}" is less than one byte; set it to a whole number of bytes of at least 1, or unset it for the default of ${DEFAULT_IMPORT_MAX_FILE_SIZE}`,
    );
  }
  return bytes;
}
