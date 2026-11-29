import { RuleTester } from 'eslint';
import { it } from 'vitest';

import rule from './no-literal-ui-copy.js';

const ruleTester = new RuleTester({ languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } } });

it('rejects unlocalized text, placeholders, conditional copy, and nested accessibility props', () => {
  ruleTester.run('no-literal-ui-copy', rule, {
    valid: [
      '<a href="/settings">{t("settings")}</a>',
      '<span>→</span>',
      '<h1>taskoid</h1>',
      '<span>{variant === "nav" ? t("switchView") : null}</span>',
      '<Button slotProps={{ input: { "aria-label": t("password"), id: "login" } }} />',
    ],
    invalid: [
      { code: '<button>Add task</button>', errors: [{ messageId: 'literal' }] },
      { code: '<Input placeholder="New task" />', errors: [{ messageId: 'literal' }] },
      { code: '<Alert>{saved ? "Done" : t("pending")}</Alert>', errors: [{ messageId: 'literal' }] },
      { code: '<Input slotProps={{ input: { "aria-label": `Complete ${title}` } }} />', errors: [{ messageId: 'literal' }] },
      { code: 'const copy = { title: "New project" };', errors: [{ messageId: 'literal' }] },
    ],
  });
});
