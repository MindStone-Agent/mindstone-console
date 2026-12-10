// Offline check of the journey's button locators (#178): Playwright matches `getByRole('button', { name })` as a
// case-insensitive substring unless `exact: true` is set, so "Turn on" also matched "Turn on advanced settings" once
// the shell tools card added it, and J7 failed in strict mode. This fails when a locator without `exact: true`
// names a button whose name is part of another known button's name:
// - every literal button name the journey itself uses, and
// - the Console's other buttons on the pages the journey drives (KNOWN_BUTTONS below; add a button here when a
//   change adds one whose name contains, or is contained in, another).
// It reads journey.spec.ts as text. A name built at runtime (a template) can't be checked and is skipped.
// Run by run-journey.sh with X5.
//
//   node locator-names.selftest.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const spec = readFileSync(join(here, '..', 'journey.spec.ts'), 'utf8');

/** Buttons on the pages the journey drives that it doesn't click, but that share words with ones it does. */
export const KNOWN_BUTTONS = [
  'Turn on advanced settings',
  'Turn on and save',
  'Turn on and approve',
  'Turn off',
  'Show all',
  'Show less',
  'Show more',
  'Show older changes',
  'Dismiss',
  'Disable account',
  'Delete account',
  'Reset password',
  'Stop running work',
  'Add a user',
];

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

/** The locators that would also match another known button. */
export function collisions(text, extra = KNOWN_BUTTONS) {
  const locators = buttonLocators(text);
  const known = [...new Set([...locators.map((l) => l.name), ...extra])];
  return locators
    .filter((l) => !l.exact)
    .flatMap((l) => {
      const others = known.filter(
        (k) =>
          k.toLowerCase() !== l.name.toLowerCase() &&
          k.toLowerCase().includes(l.name.toLowerCase()),
      );
      return others.length
        ? [
            `journey.spec.ts:${l.line} "${l.name}" also matches ${others.map((o) => `"${o}"`).join(', ')}: add exact: true`,
          ]
        : [];
    });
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

// The checker itself: it catches the J7 case, and lets an exact or a unique name through.
check(
  collisions(`page.getByRole('button', { name: 'Turn on' }).click();`).length === 1,
  'a substring locator for "Turn on" is caught (it also matches "Turn on advanced settings")',
);
check(
  collisions(`page.getByRole('button', { name: 'Turn on', exact: true }).click();`).length === 0,
  'the same locator with exact: true passes',
);
check(
  collisions(`page.getByRole('button', { name: 'Make active' })`).length === 0,
  'a name no other button contains passes',
);
check(
  collisions(
    `a.getByRole('button', { name: 'Delete' }); b.getByRole('button', { name: 'Delete account' });`,
  ).length === 1,
  'two names the journey uses: the shorter one, unpinned, is caught',
);
check(
  buttonLocators(`x.getByRole('button', { name: \`\${n}\` })`).length === 0,
  'a template name is skipped, not guessed',
);

// The journey as it is.
const found = collisions(spec);
for (const line of found) console.log(`     ${line}`);
check(
  found.length === 0,
  `journey.spec.ts: no button locator also matches another known button (${buttonLocators(spec).length} locators)`,
);

console.log(
  `locator names self-test: ${checks - failures}/${checks} checks passed${failures ? `, ${failures} FAILED` : ''}`,
);
process.exit(failures ? 1 : 0);
