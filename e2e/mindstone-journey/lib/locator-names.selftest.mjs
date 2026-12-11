// Offline check of the journey's button locators (#178): Playwright matches `getByRole('button', { name })` as a
// case-insensitive substring unless `exact: true` is set, so "Turn on" also matched "Turn on advanced settings" once
// the shell tools card added it, and J7 failed in strict mode. A list of known button names would never be complete,
// so the rule is structural: every button locator with a literal name sets `exact: true`, unless its line says
// `// substring ok: <why>` with a reason (a deliberate substring match). It reads journey.spec.ts and lib/journey.ts,
// and finds a literal name in either quote style and wherever it sits among the options. A locator by test id needs
// neither. A name built at runtime (a template, a variable or a regex) can't be read here and is not checked.
// Run by run-journey.sh with X5.
//
//   node locator-names.selftest.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
/** The files the journey's locators live in, relative to the journey folder. */
const FILES = ['journey.spec.ts', 'lib/journey.ts'];

/** Every `getByRole('button', { … })` with a literal name anywhere in its options, its line and whether it is exact. */
export function buttonLocators(text) {
  const out = [];
  const call = /getByRole\(\s*(['"])button\1\s*,\s*\{([^}]*)\}/g;
  let m;
  while ((m = call.exec(text))) {
    const name = /\bname:\s*(['"])((?:(?!\1)[^\\]|\\.)*)\1/.exec(m[2]);
    if (!name) continue; // a template, a variable or a regex: not checked
    out.push({
      name: name[2],
      exact: /\bexact:\s*true\b/.test(m[2]),
      line: text.slice(0, m.index).split('\n').length,
    });
  }
  return out;
}

/** The locators that aren't exact and don't say why a substring match is wanted (the reason must be there). */
export function unpinned(text, file = 'journey.spec.ts') {
  const lines = text.split('\n');
  return buttonLocators(text)
    .filter((l) => !l.exact && !/\/\/ substring ok: \S/.test(lines[l.line - 1]))
    .map(
      (l) =>
        `${file}:${l.line} "${l.name}" is not exact: add exact: true (or "// substring ok: <why>")`,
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
  unpinned(`page.getByRole('button', { name: 'Show' }).click(); // substring ok:`).length === 1,
  'the opt-out with no reason after it does not count',
);
check(
  unpinned(`page.getByRole("button", { name: "Turn on" }).click();`).length === 1,
  'a double-quoted locator is caught',
);
check(
  unpinned(`page.getByRole('button', { includeHidden: true, name: 'Turn on' }).click();`).length ===
    1,
  'a locator with another option before name is caught',
);
check(
  unpinned(`page.getByRole('button', { exact: false, name: 'Turn on' }).click();`).length === 1,
  'exact: false before name is caught',
);
check(
  unpinned(
    `page.getByRole('button', { includeHidden: true, name: 'Turn on', exact: true }).click();`,
  ).length === 0,
  'exact: true anywhere among the options passes',
);
check(
  unpinned(`page.getByTestId('ms-shell-tools-unlock').click();`).length === 0,
  'a locator by test id needs neither',
);
check(
  buttonLocators(`x.getByRole('button', { name: \`\${n}\` })`).length === 0,
  'a template name is skipped, not guessed',
);

// The journey as it is, in both files that hold locators.
let total = 0;
for (const file of FILES) {
  const text = readFileSync(join(here, '..', file), 'utf8');
  const found = unpinned(text, file);
  for (const line of found) console.log(`     ${line}`);
  const count = buttonLocators(text).length;
  total += count;
  check(
    found.length === 0,
    `${file}: every literal button locator is exact or says why not (${count} locators)`,
  );
}
// None at all means the files moved or emptied, or the pattern stopped matching: that fails. One file may have none
// (lib/journey.ts has a single one, and a test id there needs no check).
check(total > 0, `the journey has literal button locators to check (${total})`);

console.log(
  `locator names self-test: ${checks - failures}/${checks} checks passed${failures ? `, ${failures} FAILED` : ''}`,
);
process.exit(failures ? 1 : 0);
