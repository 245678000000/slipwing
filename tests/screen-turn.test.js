'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtempSync, writeFileSync, existsSync, utimesSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createScreenTurn } = require('../lib/screen-turn');
const { runScript } = require('../lib/script-run');

const freshPath = () => join(mkdtempSync(join(tmpdir(), 'slipwing-turn-')), 'screen-turn.json');

test('a second run waits while the first holds the mouse and keyboard, then takes them', async () => {
  const path = freshPath();
  const first = createScreenTurn({ path });
  const second = createScreenTurn({ path });
  assert.equal(first.tryTake('desktop'), true);
  assert.equal(second.tryTake('desktop'), false);
  assert.equal(second.holder().pid, process.pid);
  const waiting = second.take('visible.click');
  setTimeout(() => first.release(), 300);
  const waited = await waiting;
  assert.ok(waited >= 250, 'waited ' + waited + ' ms');
  assert.equal(second.held(), true);
  second.close();
  assert.equal(existsSync(path), false);
});

test('a run that already holds the turn takes it again at once', async () => {
  const turn = createScreenTurn({ path: freshPath() });
  assert.ok(await turn.take('desktop') < 100);
  assert.ok(await turn.take('visible.type') < 100);
  turn.close();
});

test('a holder whose process is gone or whose heartbeat stopped is passed over', () => {
  const gone = freshPath();
  writeFileSync(gone, JSON.stringify({ pid: 999999, token: 'old', since: '2026-12-01T00:00:00.000Z' }));
  const after = createScreenTurn({ path: gone, alive: () => false });
  assert.equal(after.tryTake('desktop'), true);
  after.close();

  const silent = freshPath();
  writeFileSync(silent, JSON.stringify({ pid: process.pid, token: 'quiet', since: '2026-12-01T00:00:00.000Z' }));
  const long = new Date(Date.now() - 60000);
  utimesSync(silent, long, long);
  const next = createScreenTurn({ path: silent });
  assert.equal(next.tryTake('desktop'), true);
  next.close();
});

test('waiting past the limit sends nothing and names who holds the turn', async () => {
  const path = freshPath();
  const holder = createScreenTurn({ path });
  holder.tryTake('desktop.type');
  const waiter = createScreenTurn({ path });
  await assert.rejects(waiter.take('desktop', { limitMs: 300 }), err => err.code === 'INPUT_BUSY' &&
    err.details.holder.pid === process.pid && err.details.holder.what === 'desktop.type' && /sent nothing/.test(err.message));
  holder.close();
});

test('closing a run stops its wait for the turn', async () => {
  const path = freshPath();
  const holder = createScreenTurn({ path });
  holder.tryTake('desktop');
  const waiter = createScreenTurn({ path });
  const waiting = waiter.take('desktop');
  setTimeout(() => waiter.close(), 200);
  await assert.rejects(waiting, { code: 'INPUT_BUSY' });
  holder.close();
});

test('a run whose real-input step had to wait says so, and gives the turn back when it ends', async () => {
  const path = freshPath();
  const other = createScreenTurn({ path });
  other.tryTake('visible.type');
  setTimeout(() => other.release(), 1300);
  const turn = createScreenTurn({ path });
  const call = async (binary, args) => {
    if (args[0] === 'list-windows') return [{ id: 'w-7', app_name: 'notepad.exe', title: '记事本' }];
    if (args.includes('--headed')) return { action: 'press' };
    throw new Error('unexpected ' + args.join(' '));
  };
  const reply = await runScript("await desktop.cmd('--headed', 'press', 'ctrl+s'); return 'ok';",
    { native: 'desktop', browser: 'browser', call, allowInput: true, turn });
  assert.equal(reply.result, 'ok');
  assert.match(reply.steps[0], /waited \d+ s for another task to finish with the mouse and keyboard/);
  assert.equal(reply.input_used, true);
  assert.equal(existsSync(path), false);
});

test('background steps never wait for the turn', async () => {
  const path = freshPath();
  const other = createScreenTurn({ path });
  other.tryTake('visible.type');
  const call = async (binary, args) => {
    if (args[0] === 'list-windows') return [{ id: 'w-7', app_name: 'notepad.exe', title: '记事本' }];
    return { ok: true };
  };
  const started = Date.now();
  const reply = await runScript("return await desktop.windows('记事本');",
    { native: 'desktop', browser: 'browser', call, allowInput: true, turn: createScreenTurn({ path }) });
  assert.equal(reply.result.length, 1);
  assert.ok(Date.now() - started < 1000);
  other.close();
});

test('a run whose time runs out while it waits stops with INPUT_BUSY before its own timeout, and sends nothing', async () => {
  const path = freshPath();
  const other = createScreenTurn({ path });
  other.tryTake('visible.type');
  const sent = [];
  const call = async (binary, args) => { sent.push(args); return { ok: true }; };
  await assert.rejects(runScript("await desktop.cmd('--headed', 'press', 'ctrl+s');",
    { native: 'desktop', browser: 'browser', call, allowInput: true, timeout: 2600, turn: createScreenTurn({ path }) }),
  err => err.code === 'INPUT_BUSY' && err.details.holder.what === 'visible.type');
  assert.deepEqual(sent, []);
  other.close();
});
