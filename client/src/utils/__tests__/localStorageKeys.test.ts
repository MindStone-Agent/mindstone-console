import fs from 'fs';
import path from 'path';

/** Every localStorage key the app names is a `LocalStorageKeys` value, so the clear on signing out
 * (and on a tab loading fresh for another account) sees it and `LOCAL_STORAGE_KEYS_NOT_PER_USER`
 * gives the reason when one is kept. A key written as a literal string, or as a template that
 * starts with literal text, bypasses both. */
const ROOT = path.resolve(__dirname, '../../../..');
const SOURCES = ['client/src', 'packages/data-provider/src'];
const LITERAL_KEY =
  /localStorage\s*\.\s*(?:setItem|getItem|removeItem)\(\s*(?:['"]|`(?!\$\{))|localStorage\s*\[\s*(?:['"]|`(?!\$\{))/;

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return /^(__tests__|__mocks__|test|tests)$/.test(entry.name) ? [] : sourceFiles(full);
    }
    return /\.(ts|tsx|js|jsx)$/.test(entry.name) && !/\.(spec|test)\.[jt]sx?$/.test(entry.name)
      ? [full]
      : [];
  });
}

describe('localStorage keys', () => {
  it('are never written as a literal string outside LocalStorageKeys', () => {
    const files = SOURCES.flatMap((dir) => sourceFiles(path.join(ROOT, dir)));
    const found: string[] = [];
    for (const file of files) {
      fs.readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, index) => {
          if (LITERAL_KEY.test(line)) {
            found.push(`${path.relative(ROOT, file)}:${index + 1}: ${line.trim()}`);
          }
        });
    }

    expect(files.length).toBeGreaterThan(100);
    expect(found).toEqual([]);
  });

  it('the check finds each literal form', () => {
    const forms = [
      "localStorage.getItem('lang')",
      'localStorage.setItem("side:width", "1")',
      'localStorage.removeItem(`flag`)',
      "window.localStorage.getItem('color-theme')",
      "localStorage['lang']",
    ];
    const allowed = [
      'localStorage.getItem(LocalStorageKeys.LANGUAGE)',
      'localStorage.setItem(`${LocalStorageKeys.FILES_DRAFT}${id}`, record)',
      'localStorage.removeItem(key)',
    ];
    expect(forms.filter((form) => !LITERAL_KEY.test(form))).toEqual([]);
    expect(allowed.filter((form) => LITERAL_KEY.test(form))).toEqual([]);
  });
});
