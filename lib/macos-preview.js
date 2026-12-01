'use strict';

const { spawnSync } = require('node:child_process');
const { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { isAbsolute, join, resolve } = require('node:path');
const { parseArgs } = require('node:util');
const { versionReport } = require('./bundle-version');
const { invoke } = require('./script-call');
const { runScript } = require('./script-run');

const desktop = join(__dirname, '..', 'native', 'agent-desktop');
const browser = join(__dirname, '..', 'native', 'agent-browser');
const session = 'slipwing';
const allowedDesktop = new Set(['list-windows', 'list-apps', 'snapshot', 'get', 'set-value', 'click']);
const diagnostics = new Set(['status', 'permissions', 'list-windows', 'list-apps', '--version', '--help']);
const backgroundWeb = new Set(['open', 'read', 'snapshot', 'get', 'eval', 'find', 'fill', 'type', 'click',
  'check', 'uncheck', 'select', 'press', 'wait', 'is', 'tab', 'scroll', 'keydown', 'keyup', 'close']);
const browserRoutingFlag = /^--(?:cdp|auto-connect|no-auto-connect|profile|headed|config|executable-path|namespace|session(?:-name)?|restore(?:-[a-z-]+)?|state|engine|provider|plugin|args|extensions)(?:=|$)/;

const guide = [
  'Slipwing for Apple Silicon — preview',
  'Run one trusted JavaScript workflow via CLI or the local stdio MCP. Web calls use an isolated headless Chrome and are closed at the end of each run.',
  'Desktop actions use macOS Accessibility. Target an already-open window; keep it unminimized. No visual click, native typing, focus changes, or foreground fallback.',
  'Web: await web.open(url), web.read(), web.text("css:#element"), web.value(target), web.fill(target, value), web.click(target), web.waitText(text).',
  'Desktop: await desktop.windows(filter), desktop.read(window, { refs: true }), desktop.fill(window, label, value), desktop.value(window, label), desktop.click(window, label).',
  'Catch action errors only when you can independently verify the effect. Verify written values; never assume a click succeeded by silence.',
  'Use args.NAME for input, and return a value. For sending, submitting, paying, or deleting, obtain separate user confirmation; allow_final is off by default.',
  'Run trusted workflows only. This local stdio process is not a JavaScript sandbox.',
].join('\n');
const help = [
  'Slipwing for Apple Silicon — preview',
  'slipwing --version',
  'slipwing desktop status | permissions --guide | list-windows | list-apps',
  'slipwing run [--file SCRIPT.js] [--args JSON | --args-file FILE.json] [--timeout-ms MS] [--allow-final]',
  'slipwing run --api   (workflow guide; scripts can also be piped into run)',
  'slipwing mcp         (stdio MCP: workflow_guide and workflow_run)',
].join('\n');

function error(message, code = 'MACOS_UNSUPPORTED') {
  return Object.assign(new Error(message), { code });
}

function privateState() {
  const root = resolve(process.env.SLIPWING_HOME || join(homedir(), '.slipwing-mac'));
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = lstatSync(root);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw error('Slipwing state directory must be owned by you, private (0700), and not a symbolic link: ' + root, 'STATE_NOT_PRIVATE');
  }
  process.env.AGENT_DESKTOP_HOME = root;
  return root;
}

function chromePath() {
  const relative = 'Google Chrome.app/Contents/MacOS/Google Chrome';
  const custom = process.env.SLIPWING_CHROME_BIN;
  if (custom && !isAbsolute(custom)) throw error('SLIPWING_CHROME_BIN must be an absolute path.', 'INVALID_ARGS');
  const path = (custom ? [custom] : [join('/Applications', relative), join(homedir(), 'Applications', relative)]).find(existsSync);
  if (!path) throw error('Install Google Chrome or set SLIPWING_CHROME_BIN to its absolute executable path.', 'CHROME_NOT_FOUND');
  return path;
}

function desktopArgs(args) {
  if (!allowedDesktop.has(args[0]) || args.some(arg => /^--(?:headed|human|post|when-idle)(?:=|$)/.test(arg))) {
    throw error('Apple Silicon preview supports background Accessibility actions only. Use an exposed control; no mouse fallback was sent.');
  }
}

function previewRunner() {
  // A short, owner-only socket directory keeps even a CLI command in another app
  // or in a personal Chrome session from ever connecting to this daemon.
  const root = mkdtempSync('/tmp/slipwing-mac-');
  const config = join(root, 'config.json');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGENT_BROWSER_')));
  Object.assign(env, { AGENT_BROWSER_SOCKET_DIR: root, AGENT_BROWSER_CONFIG: config, AGENT_BROWSER_IDLE_TIMEOUT_MS: '60000' });
  writeFileSync(config, '{}\n', { mode: 0o600 });
  const lifetime = new AbortController();
  let browserPrefix, closing;
  const forward = (binary, args, options) => {
    lifetime.signal.throwIfAborted();
    const signal = options?.signal ? AbortSignal.any([options.signal, lifetime.signal]) : lifetime.signal;
    if (binary === desktop) { desktopArgs(args); return invoke(binary, args, { ...options, env, signal }); }
    const at = args.indexOf('--json');
    const command = args[at + 1];
    if (at < 0 || !backgroundWeb.has(command) || args.slice(at + 2).some(arg => browserRoutingFlag.test(arg))) {
      throw error('Use a supported web helper in the isolated browser, without browser routing flags.');
    }
    browserPrefix ??= ['--config', config, '--no-auto-connect', '--headed', 'false', '--executable-path', chromePath()];
    return invoke(binary, [...browserPrefix, ...args], { ...options, env, signal });
  };
  return {
    run: (source, { args, timeout, allowFinal }) => runScript(source, {
      desktopOnlyAX: true, webRaw: false, call: forward, env, args, timeout, allowFinal,
      browserCheckSuggestion: 'The preview only uses an isolated browser. Open the page yourself, and pass along any content the workflow needs.',
      native: desktop, browser, flags: ['--session', session],
    }),
    close() {
      return closing ??= (async () => {
        lifetime.abort(error('The isolated workflow is closing.', 'CANCELLED'));
        if (browserPrefix) {
          try { await invoke(browser, [...browserPrefix, '--session', session, '--json', 'close', '--all'], { env, timeout: 6000 }); }
          catch { /* The short idle timer is the fallback if the owned daemon exited. */ }
        }
        rmSync(root, { force: true, recursive: true });
      })();
    },
  };
}

function runOptions(argv) {
  for (const arg of argv) {
    if (/^--(?:chrome|space|session|allow-input|pointer|pace|screen|detach|save|about|param|replace)(?:=|$)/.test(arg)) {
      throw error(arg + ' is outside the Apple Silicon preview: use a clean background run.');
    }
  }
  const { values } = parseArgs({ args: argv, options: {
    file: { type: 'string' }, args: { type: 'string' }, 'args-file': { type: 'string' },
    'timeout-ms': { type: 'string' }, 'allow-final': { type: 'boolean' }, mode: { type: 'string' }, api: { type: 'boolean' },
  } });
  if (values.mode && values.mode !== 'background') throw error('Apple Silicon preview runs in the background only.');
  return values;
}

function diagnostic(binary, argv) {
  const child = spawnSync(binary, argv, { stdio: 'inherit' });
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
}

async function main(argv, { leave }) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw error('This package targets Apple Silicon and requires arm64 Node.js.');
  if (Number(process.versions.node.split('.')[0]) < 22) throw error('Slipwing requires Node.js 22 or later.', 'NODE_VERSION');
  if (!argv.length || argv.includes('--help')) { console.log(help); return; }
  const [command, ...rest] = argv;
  if (command === '--version') {
    console.log(JSON.stringify({ ok: true, data: versionReport({ nativeBinary: desktop, browserBinary: browser }) }));
    return;
  }
  if (command === 'desktop') {
    if (!diagnostics.has(rest[0])) throw error('Use desktop status, permissions, list-windows or list-apps; act on controls in run.');
    if (rest.some(arg => /^--(?:headed|human)(?:=|$)/.test(arg))) throw error('Foreground input is outside the Mac preview.');
    // Permissions has state-changing subcommands in some upstream versions; expose just inspection and the guide.
    if (rest[0] === 'permissions' && rest.length > 1 && !(rest.length === 2 && rest[1] === '--guide')) throw error('Use desktop permissions or desktop permissions --guide.');
    privateState();
    diagnostic(desktop, rest);
    return;
  }
  if (command === 'browser' && rest.length === 1 && rest[0] === '--version') { diagnostic(browser, rest); return; }
  if (command === 'mcp') {
    privateState();
    await require('./mcp-server').serve({ workflowPath: join(__dirname, '..', 'bin', 'workflow.js'), preview: guide });
    return;
  }
  if (command !== 'run') throw error('Available in this Mac preview: run, desktop diagnostics, mcp, --version and --help.');
  const values = runOptions(rest);
  if (values.api) { console.log(guide); return; }
  if (values.args !== undefined && values['args-file'] !== undefined) throw error('Choose --args or --args-file.', 'INVALID_ARGS');
  const timeout = Number(values['timeout-ms'] ?? '120000');
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 300000) throw error('--timeout-ms must be an integer from 1 to 300000.', 'INVALID_ARGS');
  let argValues;
  try { argValues = JSON.parse(values['args-file'] ? readFileSync(values['args-file'], 'utf8') : values.args ?? '{}'); }
  catch (err) { if (err instanceof SyntaxError) throw error('Script arguments must be a JSON object.', 'INVALID_ARGS'); throw err; }
  if (!argValues || typeof argValues !== 'object' || Array.isArray(argValues)) throw error('Script arguments must be a JSON object.', 'INVALID_ARGS');
  if (!values.file && process.stdin.isTTY) throw error('Pass --file SCRIPT.js or pipe the script to run.', 'INVALID_ARGS');
  const source = readFileSync(values.file ?? 0, 'utf8').replace(/^\uFEFF/, '');
  privateState();
  const runner = previewRunner();
  let interrupted = false;
  const stop = () => {
    interrupted = true;
    runner.close().finally(() => leave(130));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const data = await runner.run(source, { args: argValues, timeout, allowFinal: values['allow-final'] === true });
    if (!interrupted) console.log(JSON.stringify({ ok: true, data }));
  } catch (err) {
    if (!interrupted) throw err;
  } finally {
    await runner.close();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
  leave(interrupted ? 130 : 0);
}

module.exports = { main };
