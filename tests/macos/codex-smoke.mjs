import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { equal, ok } from 'node:assert/strict';

const home = process.argv[2];
const input = process.argv.includes('--from-stdin') ? JSON.parse(readFileSync(0, 'utf8')) : undefined;
const child = spawn('codex', ['app-server', '--stdio'], { env: { ...process.env, CODEX_HOME: home }, stdio: ['pipe', 'pipe', 'pipe'], cwd: home });
child.stderr.resume();
const results = new Map();
const lines = createInterface({ input: child.stdout });
let id = 0;
lines.on('line', line => {
  const reply = JSON.parse(line);
  if (reply.id !== undefined && 'method' in reply) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: reply.id, error: { code: -32601, message: 'No interactive approvals in this fixture' } }) + '\n');
  } else {
    const f = results.get(reply.id);
    if (f) f(reply);
  }
});
function send(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
}
function call(method, params) {
  return new Promise((resolve, reject) => {
    const request = ++id;
    const timer = setTimeout(() => reject(new Error(method + ' timed out')), 40000);
    results.set(request, response => {
      clearTimeout(timer); results.delete(request);
      if (response.error) reject(new Error(method + ': ' + response.error.message));
      else resolve(response.result);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, id: request, params }) + '\n');
  });
}
try {
  await call('initialize', { clientInfo: { name: 'slipwing-qa', title: 'Slipwing QA', version: '1.0.0' }, capabilities: { experimentalApi: true } });
  send('initialized');
  const status = await call('mcpServerStatus/list', { serverName: 'slipwing-mac', detail: 'toolsAndAuthOnly' });
  const server = status.data.find(s => s.name === 'slipwing-mac');
  ok(server, JSON.stringify(status));
  equal(server.toolsError, null);
  const tools = Object.keys(server.tools).sort();
  equal(tools.join(','), 'workflow_guide,workflow_run');
  const { thread } = await call('thread/start', { cwd: home, ephemeral: true });
  const result = await call('mcpServer/tool/call', { threadId: thread.id, server: 'slipwing-mac', tool: 'workflow_run',
    arguments: input ?? { script: 'return { check: "Codex local MCP", value: args.value };', args: { value: 73 } } });
  equal(result.isError, false, JSON.stringify(result));
  if (!input) equal(result.structuredContent.data.result.value, 73);
  console.log(JSON.stringify({ codex_app_server: 'PASS', tools, execution_verified: true, result: result.structuredContent }));
} finally {
  lines.close();
  child.stdin.end();
  child.kill('SIGTERM');
}
