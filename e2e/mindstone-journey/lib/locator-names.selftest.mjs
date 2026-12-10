// Offline check of the journey's button locators (#178): Playwright matches `getByRole('button', { name })` as a
// case-insensitive substring unless `exact: true` is set, so "Turn on" also matched "Turn on advanced settings" once
// the shell tools card added it, and J7 failed in strict mode. A list of known button names would never be complete,
// so the rule is structural: every button locator with a literal name sets `exact: true`, unless its line says
// `// substring ok: <why>` (a deliberate substring match). A locator by test id needs neither. A name built at
// runtime (a template, a variable or a regex) can't be read here and is not checked.
// Run by run-journey.sh with X5.
//
//   node locator-names.selftest.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const spec = readFileSync(join(here, '..', 'journey.spec.ts'), 'utf8');

/** Every `getByRole('button', { name: '…' … })` with a literal name, with its line and whether it is exact. */
export function buttonLocators(text) {
  const out = [];
  const pattern =
    /getByRole\(\s*'button'\s*,\s*\{\s*name:\s*(['"])((?:(?!\1)[^\\]|\\.)*)\1([^}]*)\}/g;
  let m;
  while ((m = pattern.exec(text))) {
    out.push({
      name: m[2],
      exact: /\bexact:\s*true\b/.test(m[3]),
      line: text.slice(0, m.index).split('\n').length,
    });
  }
  return out;
}

/** The locators that aren't exact and don't say why a substring match is wanted. */
export function unpinned(text) {
  const lines = text.split('\n');
  return buttonLocators(text)
    .filter((l) => !l.exact && !/\/\/ substring ok:/.test(lines[l.line - 1]))
    .map(
      (l) =>
        `journey.spec.ts:${l.line} "${l.name}" is not exact: add exact: true (or "// substring ok: <why>")`,
    );
}

let failures = 0;
let checks = 0;
function check(ok, what) {
  checks += 1;
  if (ok) console.log(`ok   ${what}`);
  else {
    failures += 1;
    console.log(`FAIL ${what}`);
  }
}

// The checker itself.
check(
  unpinned(`page.getByRole('button', { name: 'Turn on' }).click();`).length === 1,
  'the J7 case, "Turn on" without exact: true, is caught',
);
check(
  unpinned(`page.getByRole('button', { name: 'Make active' }).click();`).length === 1,
  'a name no other button has today is caught too: the rule does not depend on a list of names',
);
check(
  unpinned(`page.getByRole('button', { name: 'Turn on', exact: true }).click();`).length === 0,
  'the same locator with exact: true passes',
);
check(
  unpinned(
    `page.getByRole('button', { name: 'Show' }).click(); // substring ok: any of Show all, Show less`,
  ).length === 0,
  'a deliberate substring match passes when its line says why',
);
check(
  unpinned(`page.getByRole('button', { name: 'Show' }).click(); // substring`).length === 1,
  'a comment that is not the opt-out does not count',
);
check(
  unpinned(`page.getByTestId('ms-shell-tools-unlock').click();`).length === 0,
  'a locator by test id needs neither',
);
check(
  buttonLocators(`x.getByRole('button', { name: \`\${n}\` })`).length === 0,
  'a template name is skipped, not guessed',
);

// The journey as it is.
const found = unpinned(spec);
for (const line of found) console.log(`     ${line}`);
check(
  found.length === 0,
  `journey.spec.ts: every literal button locator is exact or says why not (${buttonLocators(spec).length} locators)`,
);

console.log(
  `locator names self-test: ${checks - failures}/${checks} checks passed${failures ? `, ${failures} FAILED` : ''}`,
);
process.exit(failures ? 1 : 0);
