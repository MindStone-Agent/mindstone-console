import { DEFAULT_IMPORT_MAX_FILE_SIZE, resolveImportMaxFileSize } from './import';

describe('resolveImportMaxFileSize', () => {
  const original = process.env.CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES;
    } else {
      process.env.CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES = original;
    }
  });

  it('uses the default when the variable is unset', () => {
    delete process.env.CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES;
    expect(resolveImportMaxFileSize()).toBe(DEFAULT_IMPORT_MAX_FILE_SIZE);
  });

  it('keeps a whole number of bytes as given', () => {
    process.env.CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES = '1048576';
    expect(resolveImportMaxFileSize()).toBe(1048576);
  });

  it('refuses to start when the value is less than one whole byte', () => {
    process.env.CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES = '0.5';
    expect(() => resolveImportMaxFileSize()).toThrow(
      'CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES="0.5" is less than one byte',
    );
  });

  it('floors a fractional number of bytes, the only kind of limit multer accepts', () => {
    process.env.CONVERSATION_IMPORT_MAX_FILE_SIZE_BYTES = '1048576.9';
    expect(resolveImportMaxFileSize()).toBe(1048576);
  });
});
