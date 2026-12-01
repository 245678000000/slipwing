'use strict';

const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { test } = require('node:test');
const { join } = require('node:path');
const { space, spaceFlags, spaceDir, installedChrome, openSignIn } = require('../lib/space');

function fakeBrowser(sessions = []) {
  const calls = [];
  const call = async (binary, args) => {
    calls.push(args);
    if (args.includes('list')) return { sessions };
    if (args.includes('open')) return { url: args.at(-1), title: '登录' };
    return { closed: true };
  };
  return { call, calls };
}

function fakePlain() {
  const opened = [];
  const closed = [];
  return {
    plain: {
      open: (chrome, url, profile) => opened.push({ chrome, url, profile }),
      close: profile => closed.push(profile),
    },
    opened,
    closed,
  };
}

async function withHome(home, run) {
  const before = process.env.AGENT_DESKTOP_HOME;
  process.env.AGENT_DESKTOP_HOME = home;
  try { return await run(); } finally {
    if (before === undefined) delete process.env.AGENT_DESKTOP_HOME; else process.env.AGENT_DESKTOP_HOME = before;
  }
}

async function withChrome(chrome, run) {
  const before = process.env.AGENT_DESKTOP_SPACE_CHROME;
  process.env.AGENT_DESKTOP_SPACE_CHROME = chrome;
  try { return await run(); } finally {
    if (before === undefined) delete process.env.AGENT_DESKTOP_SPACE_CHROME; else process.env.AGENT_DESKTOP_SPACE_CHROME = before;
  }
}

test('the profile sits beside the state root and page commands name it with the installed Chrome', () => withHome(join('X:', 'state'), () => {
  assert.equal(spaceDir(), join('X:', 'state') + '-space');
  assert.deepEqual(spaceFlags('C:/chrome.exe'), ['--session', 'space', '--profile', spaceDir(), '--executable-path', 'C:/chrome.exe']);
  assert.deepEqual(spaceFlags(null), ['--session', 'space', '--profile', spaceDir()]);
}));

test('an explicit Chrome path wins, and no installed Chrome leaves the choice to the browser tool', () => {
  assert.equal(installedChrome({ AGENT_DESKTOP_SPACE_CHROME: 'D:/c.exe', PROGRAMFILES: 'C:/none' }), 'D:/c.exe');
  assert.equal(installedChrome({ PROGRAMFILES: join('X:', 'no-such-folder') }), undefined);
});

test('login frees the profile, then opens the sign-in page in plain Chrome', async () => withChrome('C:/chrome.exe', () => withHome(join('X:', 'state'), async () => {
  const browser = fakeBrowser();
  const { plain, opened } = fakePlain();
  const data = await space('ab', { login: 'https://example.com/login' }, browser.call, plain);
  assert.equal(data.window, 'visible');
  assert.equal(data.url, 'https://example.com/login');
  assert.equal(data.profile, join('X:', 'state') + '-space');
  assert.deepEqual(browser.calls.map(args => args.slice(args.indexOf('--json'))), [['--json', 'close']]);
  assert.deepEqual(opened, [{ chrome: 'C:/chrome.exe', url: 'https://example.com/login', profile: join('X:', 'state') + '-space' }]);
})));

test('the sign-in Chrome is detached, so it stays open after the command exits', () => {
  const started = [];
  let unref = false;
  openSignIn('C:/chrome.exe', 'https://example.com/login', 'X:/space', (command, args, options) => {
    started.push({ command, args, options });
    return { on: () => {}, unref: () => { unref = true; } };
  });
  assert.deepEqual(started, [{
    command: 'C:/chrome.exe',
    args: ['--user-data-dir=X:/space', '--no-first-run', '--no-default-browser-check', 'https://example.com/login'],
    options: { stdio: 'ignore', detached: true },
  }]);
  assert.equal(unref, true);
});

test('login refuses anything but a web address and cannot be combined with close', async () => {
  const browser = fakeBrowser();
  await assert.rejects(space('ab', { login: 'file:///C:/secrets.html' }, browser.call), /http or https/);
  await assert.rejects(space('ab', { login: 'not a url' }, browser.call), /http or https/);
  await assert.rejects(space('ab', { login: 'https://a.example', close: true }, browser.call), /either/);
  assert.equal(browser.calls.length, 0);
});

test('close stops the browser and the sign-in window, and no option reports the profile state', async () => withHome(join('X:', 'state'), async () => {
  const browser = fakeBrowser(['work', 'space']);
  const { plain, closed } = fakePlain();
  assert.equal((await space('ab', { close: true }, browser.call, plain)).window, 'closed');
  assert.deepEqual(closed, [join('X:', 'state') + '-space']);
  const profile = spaceDir();
  assert.deepEqual(await space('ab', {}, browser.call), {
    running: true, profile, profile_exists: existsSync(profile),
  });
  assert.equal((await space('ab', {}, fakeBrowser(['work']).call)).running, false);
}));
