'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setup, SERVER } = require('../lib/agent-setup');

function computer() {
  const home = mkdtempSync(join(tmpdir(), 'slipwing-setup-'));
  const env = { LOCALAPPDATA: join(home, 'AppData', 'Local'), APPDATA: join(home, 'AppData', 'Roaming') };
  return { home, env, at: (...parts) => join(home, ...parts) };
}

test('without a name only the agents on this computer are set up, each the way it takes Slipwing', () => {
  const pc = computer();
  mkdirSync(pc.at('.claude'), { recursive: true });
  mkdirSync(pc.at('.gemini', 'antigravity'), { recursive: true });
  mkdirSync(pc.at('.cursor'), { recursive: true });
  const reply = setup([], pc);
  assert.deepEqual(reply.agents.map(a => [a.agent, a.result]), [['claude-code', 'added'], ['antigravity', 'added'], ['cursor', 'added']]);
  assert.ok(readFileSync(pc.at('.claude', 'skills', 'slipwing', 'SKILL.md'), 'utf8').includes('slipwing skill'));
  assert.ok(existsSync(pc.at('.gemini', 'config', 'skills', 'slipwing', 'SKILL.md')));
  assert.deepEqual(JSON.parse(readFileSync(pc.at('.cursor', 'mcp.json'), 'utf8')), { mcpServers: { slipwing: SERVER } });
  assert.equal(existsSync(pc.at('.codex')), false, 'an agent that is not installed gets nothing');
  assert.match(reply.next, /Restart/);
  const again = setup([], pc);
  assert.deepEqual(again.agents.map(a => a.result), ['already there', 'already there', 'already there']);
  assert.equal(again.next, undefined, 'nothing changed, so nothing to restart');
});

test('an existing settings file keeps everything in it and is copied once before the first change', () => {
  const pc = computer();
  const file = pc.at('AppData', 'Roaming', 'Claude', 'claude_desktop_config.json');
  mkdirSync(pc.at('AppData', 'Roaming', 'Claude'), { recursive: true });
  const before = { preferences: { theme: 'dark' }, mcpServers: { other: { command: 'other.exe' } } };
  writeFileSync(file, '\uFEFF' + JSON.stringify(before));
  assert.equal(setup(['claude-desktop'], pc).agents[0].result, 'added');
  const after = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(after.preferences, before.preferences);
  assert.deepEqual(Object.keys(after.mcpServers), ['other', 'slipwing']);
  assert.ok(readFileSync(file + '.before-slipwing', 'utf8').includes('other.exe'));
  assert.equal(setup(['claude-desktop'], pc).agents[0].result, 'already there');
});

test('the Store build of the Claude app is found under its package folder', () => {
  const pc = computer();
  const roaming = pc.at('AppData', 'Local', 'Packages', 'Claude_pzs8sxrjxfjjc', 'LocalCache', 'Roaming', 'Claude');
  mkdirSync(roaming, { recursive: true });
  const reply = setup([], pc);
  assert.deepEqual(reply.agents.map(a => a.agent), ['claude-desktop']);
  assert.ok(existsSync(join(roaming, 'claude_desktop_config.json')));
});

test('an entry or skill of the same name that setup did not write is kept unless forced', () => {
  const pc = computer();
  mkdirSync(pc.at('.cursor'), { recursive: true });
  writeFileSync(pc.at('.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { slipwing: { command: 'node', args: ['mine.js'] } } }));
  assert.match(setup(['cursor'], pc).agents[0].result, /^kept/);
  assert.equal(setup(['cursor'], { ...pc, force: true }).agents[0].result, 'added');
  mkdirSync(pc.at('.codex', 'skills', 'slipwing'), { recursive: true });
  writeFileSync(pc.at('.codex', 'skills', 'slipwing', 'SKILL.md'), '# my own notes');
  assert.match(setup(['codex'], pc).agents[0].result, /^kept/);
  assert.equal(readFileSync(pc.at('.codex', 'skills', 'slipwing', 'SKILL.md'), 'utf8'), '# my own notes');
});

test('a settings file that is not JSON is left alone and the reply says so', () => {
  const pc = computer();
  mkdirSync(pc.at('.codeium', 'windsurf'), { recursive: true });
  writeFileSync(pc.at('.codeium', 'windsurf', 'mcp_config.json'), '{ broken');
  assert.throws(() => setup(['windsurf'], pc), err => err.code === 'ACTION_FAILED' && /left as it is/.test(err.message));
  assert.equal(readFileSync(pc.at('.codeium', 'windsurf', 'mcp_config.json'), 'utf8'), '{ broken');
});

test('remove takes out only what setup put in', () => {
  const pc = computer();
  mkdirSync(pc.at('.claude'), { recursive: true });
  mkdirSync(pc.at('.cursor'), { recursive: true });
  writeFileSync(pc.at('.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { other: { command: 'other.exe' } } }));
  setup([], pc);
  const reply = setup([], { ...pc, remove: true });
  assert.deepEqual(reply.agents.map(a => a.result), ['removed', 'removed']);
  assert.equal(existsSync(pc.at('.claude', 'skills', 'slipwing')), false);
  assert.deepEqual(JSON.parse(readFileSync(pc.at('.cursor', 'mcp.json'), 'utf8')), { mcpServers: { other: { command: 'other.exe' } } });
});

test('an unknown agent name is refused with the known ones', () => {
  assert.throws(() => setup(['vscode'], computer()), err => err.code === 'INVALID_ARGS' && /cursor/.test(err.message));
});
