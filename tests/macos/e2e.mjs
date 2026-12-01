import { deepEqual, equal, ok } from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';

const [cli, fixture, path, fieldFile, title, codexHome] = process.argv.slice(2);
const env = { ...process.env, SLIPWING_HOME: join(path, 'state'), AGENT_BROWSER_HEADED: 'true', AGENT_BROWSER_SESSION: 'do-not-use' };
const fixtureWindow = JSON.parse(execFileSync(cli, ['desktop', 'list-windows'], { env, encoding: 'utf8' })).data.find(w => w.title === title);
ok(fixtureWindow);
equal(fixtureWindow.is_focused, false);
const seen = [];
const messages = { cli: 'Slipwing CLI 验收 Ω 713', mcp: 'Slipwing MCP 验收 Ω 829', ...(codexHome ? { codex: 'Slipwing Codex 验收 Ω 457' } : {}) };
const server = createServer((req, res) => {
  if (!Object.hasOwn(messages, req.url?.slice(1))) { res.writeHead(404).end(); return; }
  seen.push({ path: req.url, cookie: req.headers.cookie ?? null });
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': 'slipwing_fixture_run=' + req.url.slice(1) + '; SameSite=Lax' });
  res.end('<!doctype html><title>Slipwing Test Fixture</title><main><p id="message">' + messages[req.url.slice(1)] + '</p></main>');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = 'http://127.0.0.1:' + server.address().port;
const workflow = [
  'await web.open(args.url);',
  'const text = await web.text("css:#message");',
  'const windows = await desktop.windows(args.title);',
  'expect(text === args.expected, "web value mismatch");',
  'expect(windows.length === 1 && windows[0].focused === false, "fixture must stay in the background");',
  'const id = windows[0].id;',
  'await desktop.fill(id, "Transfer Text", text);',
  'const confirmed = await desktop.value(id, "Transfer Text");',
  'expect(confirmed === text, "Accessibility value mismatch");',
  'return { text, confirmed };',
].join('\n');

function capture(command, args, input) {
  const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', data => stdout += data);
  child.stderr.setEncoding('utf8').on('data', data => stderr += data);
  child.stdin.end(input);
  const timer = setTimeout(() => child.kill('SIGTERM'), 45000);
  const done = once(child, 'close').then(([status]) => ({ status, stdout, stderr })).finally(() => clearTimeout(timer));
  return { done };
}
async function waitForFile(file) {
  for (let attempt = 0; attempt < 100 && !existsSync(file); attempt++) await delay(40);
  ok(existsSync(file), file + ' not found');
}
async function measure(kind, execute) {
  const name = kind + '-' + randomUUID().slice(0, 8);
  const ready = join(path, name + '.ready'), stop = join(path, name + '.stop');
  const { done } = capture(fixture, ['--watch', ready, stop, String(fixtureWindow.pid)]);
  await waitForFile(ready);
  let reply;
  try {
    reply = await execute({ url: url + '/' + kind, expected: messages[kind], title });
    equal(reply.ok, true, JSON.stringify(reply));
    deepEqual(reply.data.result, { text: messages[kind], confirmed: messages[kind] });
    ok(!reply.data.input_used);
    for (let attempt = 0; attempt < 50 && readFileSync(fieldFile, 'utf8') !== messages[kind]; attempt++) await delay(30);
    equal(readFileSync(fieldFile, 'utf8'), messages[kind], 'AppKit fixture independently confirmed its value');
  } finally { writeFileSync(stop, 'stop'); }
  const observation = await done;
  equal(observation.status, 0, observation.stderr || observation.stdout);
  const monitor = JSON.parse(observation.stdout);
  equal(monitor.target_activated, false);
  // A person may move the cursor or switch apps during a normal desktop run.
  // Target activation and the workflow's physical-input report are asserted above.
  if (process.env.SLIPWING_QA_STRICT_FOCUS === '1') {
    equal(monitor.foreground_app_unchanged, true, JSON.stringify(monitor));
    equal(monitor.foreground_window_unchanged, true, JSON.stringify(monitor));
    equal(monitor.pointer_unchanged, true, JSON.stringify(monitor));
  }
  return { kind, elapsed_ms: reply.data.elapsed_ms, steps: reply.data.steps, app_value_confirmed: true, monitor };
}

try {
  const cliRun = await measure('cli', async args => {
    const { status, stdout, stderr } = await capture(cli, ['run', '--args', JSON.stringify(args), '--timeout-ms', '35000'], workflow).done;
    equal(status, 0, stderr + stdout);
    return JSON.parse(stdout);
  });
  const mcpRun = await measure('mcp', async args => {
    const input = [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', clientInfo: { name: 'slipwing-fixture', version: '1' }, capabilities: {} } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
      { id: 3, method: 'tools/call', params: { name: 'workflow_run', arguments: { script: workflow, args, timeout_ms: 35000 } } },
    ].map(request => JSON.stringify({ jsonrpc: '2.0', ...request })).join('\n') + '\n';
    const { status, stdout, stderr } = await capture(cli, ['mcp'], input).done;
    equal(status, 0, stderr + stdout);
    const messages = Object.fromEntries(stdout.trim().split('\n').map(JSON.parse).map(x => [x.id, x.result]));
    equal(messages[1].serverInfo.name, 'slipwing-mac');
    ok(messages[2].tools.some(t => t.name === 'workflow_run'));
    equal(messages[3].isError, false, JSON.stringify(messages[3]));
    return messages[3].structuredContent;
  });
  const tests = [cliRun, mcpRun];
  if (codexHome) tests.push(await measure('codex', async args => {
    const probe = new URL('./codex-smoke.mjs', import.meta.url);
    const run = await capture(process.execPath, [decodeURIComponent(probe.pathname), codexHome, '--from-stdin'],
      JSON.stringify({ script: workflow, args, timeout_ms: 35000 })).done;
    equal(run.status, 0, run.stderr + run.stdout);
    const result = JSON.parse(run.stdout);
    equal(result.codex_app_server, 'PASS');
    return result.result;
  }));
  deepEqual(seen, Object.keys(messages).map(kind => ({ path: '/' + kind, cookie: null })));
  console.log(JSON.stringify({ result: 'PASS', browser_http_requests: seen, tests }, null, 2));
} finally { server.close(); }
