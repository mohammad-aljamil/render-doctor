import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { REPO } from './helpers/report.mjs';
import { splitFrontmatter, demote, rebasePaths, dropScriptsParagraph } from '../tools/build-agents-md.mjs';

test('AGENTS.md is in sync with SKILL.md and the fix catalog', () => {
  const r = spawnSync(process.execPath, [join(REPO, 'tools/build-agents-md.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});

test('splitFrontmatter reads top-level fields and the nested metadata version', () => {
  const { fields, body } = splitFrontmatter('---\nname: x\ndescription: Does y.\nmetadata:\n  version: "2.0.1"\n---\n\n# Body\n');
  assert.deepEqual(fields, { name: 'x', description: 'Does y.', version: '2.0.1' });
  assert.equal(body.trim(), '# Body');
});

test('demote and rebasePaths leave fenced code untouched', () => {
  const md = '# Title\nSee `references/a.md`.\n```bash\n# comment\nnode `scripts/x.mjs`\n```\n## Sub';
  assert.equal(demote(rebasePaths(md), 1),
    '## Title\nSee `skills/fix-rerenders/references/a.md`.\n```bash\n# comment\nnode `scripts/x.mjs`\n```\n### Sub');
});

test('dropScriptsParagraph fails loudly when SKILL.md wording changes', () => {
  assert.equal(dropScriptsParagraph('A\n\n`SCRIPTS` below is here.\nMore.\n\nB'), 'A\n\nB');
  assert.throws(() => dropScriptsParagraph('no such paragraph'), /was not found/);
});

test('rebasePaths rewrites markdown link targets for the given skill folder', () => {
  assert.equal(rebasePaths('See [rules](references/rules.md) and `scripts/a.mjs`.', 'skills/x'),
    'See [rules](skills/x/references/rules.md) and `skills/x/scripts/a.mjs`.');
});
