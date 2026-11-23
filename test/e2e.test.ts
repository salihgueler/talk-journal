/**
 * End-to-end tests for the talk journal API, through the same typed client the frontend uses.
 *
 * Run:  npm run test:e2e
 */
import { test } from 'node:test';
import assert from 'node:assert';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { getLastAuthCode, installCookieJar, isServerRunning } from 'aws-cdk-blocks/utils';
import type { api as ApiType, authApi as AuthApiType } from 'cdk-blocks';

// npm is npm.cmd on Windows, which spawn won't resolve without a shell.
const isWin = process.platform === 'win32';

// Node's fetch doesn't persist cookies between requests; the jar does.
installCookieJar();

let server: ChildProcess | null = null;
let api: typeof ApiType;
let authApi: typeof AuthApiType;

// E2E_PORT picks another port when 3000 is taken by something else.
const serverPort = Number(process.env.E2E_PORT ?? 3000);
const readinessUrl = `http://127.0.0.1:${serverPort}/.blocks-sandbox/config.json`;
const user = `e2e-${Date.now()}@example.com`;
const password = 'TestPass123!';

// ─── Setup ───────────────────────────────────────────────────────────────────

test.before(async () => {
  if (!await isServerRunning(serverPort)) {
    server = spawn('npm', ['run', 'dev:server', '--', '--port', String(serverPort), '--frontend-port', String(serverPort + 100)], {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: !isWin,
      shell: isWin,
      env: { ...process.env, NODE_OPTIONS: '' },
    });
    server.unref();
    await setTimeout(2000);
  }

  const mod = await import('cdk-blocks');
  api = mod.api;
  authApi = mod.authApi;

  for (let i = 0; i < 30; i++) {
    try {
      const response = await fetch(readinessUrl);
      if (response.ok) return;
    } catch {
      // The server is not listening yet.
    }
    await setTimeout(1000);
  }
  throw new Error(`Server not ready at ${readinessUrl}`);
});

test.after(() => {
  if (server?.pid) {
    try {
      if (isWin) spawnSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
      else process.kill(-server.pid, 'SIGTERM');
    } catch {}
  }
});

async function waitForStatus(talkId: string, want: string[], timeoutMs = 120_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const talk = await api.getTalk(talkId);
    if (want.includes(talk.status)) return talk;
    await setTimeout(500);
  }
  throw new Error(`talk ${talkId} never reached ${want.join('/')}`);
}

// ─── Auth ────────────────────────────────────────────────────────────────────

test('auth: signed-out callers are rejected', async () => {
  await authApi.setAuthState({ action: 'signOut' });
  await assert.rejects(() => api.listTalks());
});

/** Auth confirms the email with a code before it signs the user in. */
async function signUp(username: string) {
  await authApi.setAuthState({ action: 'signUp', username, password });
  const code = await getLastAuthCode(username);
  await authApi.setAuthState({ action: 'confirmSignUp', username, code });
  return authApi.setAuthState({ action: 'autoSignIn', username });
}

test('auth: sign up, confirm and sign in', async () => {
  const state = await signUp(user);
  assert.strictEqual(state.state, 'signedIn');
});

// ─── Talks ───────────────────────────────────────────────────────────────────

test('talks: a title is required', async () => {
  await assert.rejects(() => api.startTalk('   ', ''));
});

test('talks: record, autosave, finish, then get a summary', async () => {
  const { talkId } = await api.startTalk('  Retries   need a budget ', 'Ana');
  let talk = await api.getTalk(talkId);
  assert.strictEqual(talk.title, 'Retries need a budget');
  assert.strictEqual(talk.status, 'recording');

  const transcript = [
    { at: 3, text: 'Every consumer has to be safe to run twice.' },
    { at: 41, text: 'We page on message age, not on queue depth.' },
    { at: 50, text: '   ' },
  ];
  const notes = [{ at: 41, text: 'Check our alarms on Monday' }];

  const saved = await api.saveProgress(talkId, 45, transcript, notes);
  assert.strictEqual(saved.saved, true);
  talk = await api.getTalk(talkId);
  assert.strictEqual(talk.transcript.length, 2, 'blank segments are dropped');
  assert.strictEqual(talk.notes[0].text, 'Check our alarms on Monday');

  const upload = await api.getUploadUrl(talkId, 'audio/webm');
  assert.ok(upload.url.length > 0);
  const put = await fetch(upload.url, {
    method: 'PUT',
    headers: { 'Content-Type': upload.contentType },
    body: new Blob([new Uint8Array([26, 69, 223, 163])], { type: upload.contentType }),
  });
  assert.ok(put.ok, `upload returned ${put.status}`);

  const finished = await api.finishTalk(talkId, 60, transcript, notes, 'audio/webm');
  assert.strictEqual(finished.status, 'summarizing');

  talk = await waitForStatus(talkId, ['ready', 'failed']);
  assert.strictEqual(talk.status, 'ready', `summary failed: ${talk.error ?? ''}`);
  assert.ok((talk.summary ?? '').length > 0);
  assert.strictEqual(talk.durationSec, 60);
  assert.ok(talk.audioUrl, 'a recorded talk returns an audio link');

  const after = await api.saveProgress(talkId, 99, [], []);
  assert.strictEqual(after.saved, false, 'autosave cannot overwrite a finished talk');
});

test('talks: list is newest first and omits transcripts', async () => {
  const first = await api.startTalk('First talk', '');
  await setTimeout(5);
  const second = await api.startTalk('Second talk', '');
  const list = await api.listTalks();
  const ids = list.map((t) => t.talkId);
  assert.ok(ids.indexOf(second.talkId) < ids.indexOf(first.talkId));
  assert.ok(!('transcript' in list[0]));
});

test('talks: rename and delete', async () => {
  const { talkId } = await api.startTalk('Old name', '');
  const renamed = await api.renameTalk(talkId, 'New name');
  assert.strictEqual(renamed.title, 'New name');
  await api.deleteTalk(talkId);
  await assert.rejects(() => api.getTalk(talkId));
});

test('talks: another user cannot read my talk', async () => {
  const { talkId } = await api.startTalk('Private talk', '');
  await authApi.setAuthState({ action: 'signOut' });
  await signUp(`other-${Date.now()}@example.com`);
  await assert.rejects(() => api.getTalk(talkId));
  await assert.rejects(() => api.deleteTalk(talkId));
  await authApi.setAuthState({ action: 'signOut' });
  await authApi.setAuthState({ action: 'signIn', username: user, password });
  const mine = await api.getTalk(talkId);
  assert.strictEqual(mine.title, 'Private talk');
});
