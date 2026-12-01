'use strict';

const { test } = require('node:test');
const { equal, deepEqual, match } = require('node:assert/strict');
const { mkdtempSync, cpSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');

const root = join(__dirname, '..');
const macOnly = { skip: process.platform !== 'darwin' || process.arch !== 'arm64' };
function preview(t) {
  const dir = mkdtempSync(join(tmpdir(), 'slipwing-mac-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['bin', 'lib', 'skills', 'bundle.json']) cpSync(join(root, name), join(dir, name), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'slipwing-mac' }));
  return (args, input) => spawnSync(process.execPath, [join(dir, 'bin/workflow.js'), ...args],
    { encoding: 'utf8', input, timeout: 12000, env: { ...process.env, SLIPWING_HOME: join(dir, 'state') } });
}

test('macOS preview refuses personal Chrome and foreground modes before executing any script', macOnly, t => {
  const cli = preview(t);
  for (const option of [['--chrome'], ['--space'], ['--session','default'], ['--allow-input'], ['--mode','watch'], ['--detach']]) {
    const result = cli(['run', ...option], 'throw new Error("script must not have started");');
    equal(result.status, 1);
    equal(JSON.parse(result.stderr).code, 'MACOS_UNSUPPORTED');
  }
  const reply = cli(['--help']);
  equal(reply.status, 0);
  match(reply.stdout, /Apple Silicon/);
});

test('macOS MCP advertises just its preview tool surface and provides a matching guide', macOnly, t => {
  const cli = preview(t);
  const calls = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
    { id: 2, method: 'tools/list' },
    { id: 3, method: 'tools/call', params: { name: 'workflow_guide', arguments: {} } },
  ];
  const res = cli(['mcp'], calls.map(x => JSON.stringify({ jsonrpc: '2.0', ...x })).join('\n') + '\n');
  equal(res.status, 0);
  const result = Object.fromEntries(res.stdout.trim().split('\n').map(JSON.parse).map(x => [x.id, x.result]));
  equal(result[1].serverInfo.name, 'slipwing-mac');
  deepEqual(result[2].tools.map(x => x.name), ['workflow_guide', 'workflow_run']);
  deepEqual(Object.keys(result[2].tools[1].inputSchema.properties), ['script', 'args', 'timeout_ms', 'allow_final']);
  match(result[3].content[0].text, /isolated/);
});

test('a macOS web helper cannot treat a browser routing flag as a command argument', macOnly, t => {
  const cli = preview(t);
  const result = cli(['run'], 'return await web.open("--auto-connect");');
  equal(result.status, 1);
  equal(JSON.parse(result.stderr).code, 'MACOS_UNSUPPORTED');
  match(JSON.parse(result.stderr).error, /isolated/i);
});
