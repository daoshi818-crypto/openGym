import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { boundPort, writeState } from './helpers.mjs';
import { importHealthConnect } from '../health-connect-import.js';

const start = Date.parse('2026-09-18T01:00:00Z');
const session = (over = {}) => ({
  source: 'com.example.fitness', nativeId: 'android-id', clientId: 'source-id',
  clientVersion: '9007199254740992', modified: start + 7200000,
  day: '2026-09-17', start, end: start + 3600000, type: 56,
  title: 'Evening ride', notes: 'Outdoors', ...over,
});

test('source-scoped IDs survive corrections and distinguish client and native IDs', () => {
  const original = session();
  const noClient = session({ nativeId: 'source-id', clientId: null });
  const first = importHealthConnect(null, [original, noClient, session({ source: 'com.example.other' })]);
  assert.equal(first.added, 3);
  assert.equal(new Set(first.state.workouts.map(w => w.id)).size, 3);
  const [old] = first.state.workouts;
  assert.equal(old.d, original.day);
  assert.equal(old.start, original.start);
  assert.equal(old.end, original.end);
  assert.equal(old.name, original.title);
  assert.equal(old.note, original.notes);
  assert.deepEqual(old.entries, []);
  assert.deepEqual(old.prs, []);
  assert.equal(old.vol, 0);

  const newer = session({ nativeId: 'replacement-id', clientVersion: '9007199254740993',
    title: 'Corrected', start: start + 60000, modified: original.modified - 1 });
  const revised = importHealthConnect(first.state, [newer, original,
    { ...noClient, title: 'Corrected native record', modified: noClient.modified + 1 }]);
  assert.deepEqual([revised.added, revised.updated, revised.skipped], [0, 2, 1]);
  const corrected = revised.state.workouts.find(w => w.id === old.id);
  assert.equal(corrected.name, 'Corrected');
  assert.equal(corrected.start, newer.start);
  assert.equal(corrected.healthConnectImport.nativeId, 'replacement-id');
  assert.equal(corrected._f.start, corrected._ts);
  assert.ok(corrected._ts > old._ts);
  assert.equal(importHealthConnect(revised.state, [original, newer]).state, revised.state);
});

test('skips own exports, invalid rows and explicitly deleted workouts', () => {
  const { state } = importHealthConnect(null, [session()]);
  const id = state.workouts[0].id;
  const deleted = { ...state, workouts: [], deleted: { workouts: { [id]: state._ts + 1 } } };
  const rows = [session(), session({ source: 'ch.duartesantos.opengym' }),
    session({ source: 'ch.duartesantos.opengym.test' }), session({ clientId: 'opengym-w-example' }),
    session({ clientId: null, nativeId: '' }), session({ end: start }), session({ day: '2026-02-31' })];
  assert.deepEqual(importHealthConnect(deleted, rows), { state: deleted, added: 0, updated: 0, skipped: rows.length });
});

test('authenticated pages write normal history and revisions independently per account', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opengym-health-connect-'));
  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(dataDir, 'secret'), secret);
  const one = 'account-one', two = 'account-two';
  fs.writeFileSync(path.join(dataDir, 'db.json'), JSON.stringify({
    users: [{ id: one, name: 'One' }, { id: two, name: 'Two' }], creds: [], subs: [], invites: [],
  }));
  const existing = { id: 'local', d: '2026-09-16', entries: [] };
  writeState(dataDir, one, { _rev: 1, _wid: 'original', workouts: [existing], routines: [{ id: 'r1' }] });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: new URL('../', import.meta.url), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '0', DATA_DIR: dataDir, ORIGIN: 'http://localhost:8080', RP_ID: 'localhost' },
  });
  let log = '';
  child.stdout.on('data', chunk => { log += chunk; });
  child.stderr.on('data', chunk => { log += chunk; });
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) {
      await new Promise(resolve => { child.once('exit', resolve); child.kill(); });
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const origin = 'http://127.0.0.1:' + await boundPort(child, () => log);
  const request = async (url, account, method = 'GET', body) => {
    const headers = { 'Content-Type': 'application/json' };
    if (account) {
      const payload = account + ':' + (Date.now() + 60000) + ':0';
      headers.Authorization = 'Bearer ' + payload + '.' + crypto.createHmac('sha256', secret).update(payload).digest('base64url');
    }
    const response = await fetch(origin + url, { method, headers, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const get = account => request('/api/data', account);
  const post = (account, accountId, sessions = [session()]) =>
    request('/api/data/import/health-connect', account, 'POST', { accountId, sessions });

  assert.equal((await post(null, one)).status, 401);
  assert.equal((await post(one, two)).status, 409);
  assert.equal((await post(one, one, Array(101).fill(session()))).status, 400);
  assert.equal((await request('/api/data/rev', one)).data.rev, 1);
  assert.deepEqual(await post(one, one), { status: 200, data: { added: 1, updated: 0, skipped: 0 } });
  const first = (await get(one)).data;
  assert.equal(first.rev, 2);
  assert.equal((await request('/api/data/rev', one)).data.rev, 2);
  assert.deepEqual(first.state._wids, ['original']);
  assert.deepEqual(first.state.routines, [{ id: 'r1' }]);
  assert.deepEqual(first.state.workouts[0], existing);
  assert.deepEqual(first.state.workouts[1].entries, []);
  assert.deepEqual((await get(two)).data, { state: null, rev: 0 });
  assert.equal((await post(two, two)).data.added, 1);

  assert.deepEqual((await post(one, one)).data, { added: 0, updated: 0, skipped: 1 });
  assert.equal((await get(one)).data.state._wid, first.state._wid);
  assert.equal((await post(one, one, [session({ modified: start + 8000000, title: 'Updated ride' })])).data.updated, 1);
  const corrected = (await get(one)).data;
  assert.equal(corrected.rev, 3);
  assert.equal(corrected.state.workouts[1].id, first.state.workouts[1].id);
  assert.equal(corrected.state.workouts[1].name, 'Updated ride');
  assert.equal((await get(two)).data.state.workouts[0].name, 'Evening ride');
  assert.equal((await request('/api/data', one, 'PUT', { state: first.state, baseRev: 2 })).status, 409);
});
