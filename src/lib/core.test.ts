import test from 'node:test';
import assert from 'node:assert/strict';
import { executeVirtualShell } from './virtualShell';
import {
  extractTemplateVariables,
  interpolateTemplate,
  isDestructiveCommand,
  matchesPermissionRule,
  requiresApproval,
  fuzzyFilterFiles,
  estimateCostUsd,
} from './terminalTools';
import { DEFAULT_WORKSPACE } from './defaults';

test('virtual shell lists files, runs node script, and handles git commit', () => {
  const ws = structuredClone(DEFAULT_WORKSPACE);
  const ls = executeVirtualShell('ls', ws, '/');
  assert.equal(ls.exitCode, 0);
  assert.ok(ls.stdout.includes('app.js'));
  assert.ok(ls.stdout.includes('CLAUDE.md'));

  const nodeRun = executeVirtualShell('node utils.js', ws, '/');
  assert.equal(nodeRun.exitCode, 0);
  assert.ok(nodeRun.stdout.includes('25:00'));

  const touched = executeVirtualShell('touch notes.txt', ws, '/');
  assert.ok(touched.updatedFiles && 'notes.txt' in touched.updatedFiles);
});

test('permission rules match wildcards and enforce plan/ask/auto modes', () => {
  assert.equal(matchesPermissionRule('Bash(npm run *)', 'Bash', { command: 'npm run test' }), true);
  assert.equal(matchesPermissionRule('Bash(npm run *)', 'Bash', { command: 'rm -rf /' }), false);

  assert.equal(requiresApproval('Write', { path: 'a.js' }, 'plan', [], [], new Set()), 'deny');
  assert.equal(requiresApproval('Read', { path: 'a.js' }, 'plan', [], [], new Set()), 'allow');
  assert.equal(requiresApproval('Edit', { path: 'a.js' }, 'ask', [], [], new Set()), 'ask');
  assert.equal(requiresApproval('Edit', { path: 'a.js' }, 'auto', [], [], new Set()), 'allow');
  assert.equal(
    requiresApproval('Bash', { command: 'rm -rf src' }, 'auto', [], [], new Set()),
    'ask'
  );
  assert.equal(isDestructiveCommand('git reset --hard HEAD'), true);
});

test('template variable extraction, interpolation, fuzzy match, and cost estimation', () => {
  const body = 'Fix {{bug}} in {{file}} using {{bug}} context.';
  assert.deepEqual(extractTemplateVariables(body), ['bug', 'file']);
  assert.equal(
    interpolateTemplate(body, { bug: 'timeout', file: 'api.ts' }),
    'Fix timeout in api.ts using timeout context.'
  );
  assert.deepEqual(fuzzyFilterFiles(['src/app.js', 'utils.js', 'CLAUDE.md'], 'app'), ['src/app.js']);
  assert.equal(estimateCostUsd('freellmapi', 5000, 1000).isFree, false);
  assert.equal(estimateCostUsd('freellmapi', 5000, 1000).label, 'Gateway-dependent');
  assert.equal(estimateCostUsd('ollama', 5000, 1000).isFree, true);
});
