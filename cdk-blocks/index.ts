/**
 * Backend for the talk journal.
 *
 * A signed-in user starts a talk, records audio in the browser, keeps a live
 * transcript and timestamped notes, then stops. Stopping saves everything and
 * queues a background job that asks the summarizer Agent for takeaways. The
 * job pings the user's open tabs over Realtime when the summary is ready.
 *
 * Building Blocks: Auth, KVStore, FileBucket, AsyncJob, Agent, Realtime.
 * All of them run as local mocks under `npm run dev`.
 */
import {
  Agent,
  ApiError,
  ApiNamespace,
  AsyncJob,
  Auth,
  BedrockModels,
  FileBucket,
  KVStore,
  OllamaModels,
  Realtime,
  Scope,
} from 'aws-cdk-blocks';
import { z } from 'zod';
import { WEB_ORIGINS } from './web-origins.js';

const scope = new Scope('talk-journal');

// ─── Auth ────────────────────────────────────────────────────────────────────
// Migrated from AuthBasic (same id). AuthBasic users cannot move to Auth's
// Cognito pool, so everyone signs up again after the first deploy (see
// MIGRATION.md, "AuthBasic", in @aws-cdk-blocks/bb-auth). Sign-up confirms the
// email with a 6-digit code; Cognito's default sender caps that at 50 emails a
// day. The policy and session length match AuthBasic: no required character
// classes, 24-hour sessions. Keep this config unchanged for the first deploy,
// then commit the baseline it writes under cdk-blocks/baselines/.
const auth = new Auth(scope, 'auth', {
  emailPassword: {
    passwordPolicy: { minLength: 8, requireUppercase: false, requireLowercase: false, requireDigits: false, requireSymbols: false },
  },
  session: {
    ttlSeconds: 86_400,
    // The web app is on Amplify (*.amplify.app) and the API on API Gateway
    // (*.amazonaws.com): two registrable domains, so the session cookie must be
    // SameSite=None; Secure; Partitioned. Local dev (127.0.0.1) is unaffected.
    crossDomain: true,
  },
  // The sign-in form asks for an email, as it did with AuthBasic. The default
  // ['username', 'email'] makes email an alias and refuses an email-shaped
  // username. Fixed once the pool exists, so it ships in the first deploy.
  users: { signInWith: ['email'] },
  // Local development only: on AWS, Cognito emails the code and this never runs.
  codeDelivery: async (username, code, purpose) => {
    console.log(`[auth] ${purpose} code for ${username}: ${code}`);
  },
});
export const authApi = auth.createApi();

// ─── Data ────────────────────────────────────────────────────────────────────
const MAX_TITLE = 160;
const MAX_SEGMENTS = 4000;
const MAX_NOTES = 500;
const MAX_TEXT = 2000;

/** One finalized line of speech, `at` = seconds since recording started. */
const segmentSchema = z.object({ at: z.number().min(0), text: z.string().max(MAX_TEXT) });
/** A note the user typed, pinned to the moment they pressed Enter. */
const noteSchema = z.object({ at: z.number().min(0), text: z.string().min(1).max(MAX_TEXT) });

const statusSchema = z.enum(['recording', 'summarizing', 'ready', 'failed']);

const talkSchema = z.object({
  userId: z.string(),
  talkId: z.string(),
  title: z.string(),
  speaker: z.string(),
  startedAt: z.number(),
  durationSec: z.number(),
  status: statusSchema,
  transcript: z.array(segmentSchema),
  notes: z.array(noteSchema),
  audioKey: z.string().optional(),
  audioType: z.string().optional(),
  summary: z.string().optional(),
  error: z.string().optional(),
});
type Talk = z.infer<typeof talkSchema>;

const talks = new KVStore(scope, 'talks', {
  schema: talkSchema,
  key: { partitionKey: 'userId', sortKey: 'talkId' },
});

/** KVStore takes the key separately from the value. */
function saveTalk(talk: Talk) {
  return talks.put({ userId: talk.userId, talkId: talk.talkId }, talk);
}

// The browser PUTs the recording to a presigned S3 URL from the Amplify origin,
// so the bucket needs a CORS rule for it (FileBucket does not inherit the API's
// allowedOrigins). Playback uses <audio src>, which is not a CORS request.
const recordings = new FileBucket(scope, 'recordings', WEB_ORIGINS.length > 0 ? {
  corsRules: [{
    allowedOrigins: [...WEB_ORIGINS],
    allowedMethods: ['GET', 'PUT'],
    allowedHeaders: ['Content-Type'],
    maxAge: 3600,
  }],
} : {});

// ─── Realtime ────────────────────────────────────────────────────────────────
const rt = new Realtime(scope, 'updates', {
  namespaces: {
    talks: Realtime.namespace(z.object({ talkId: z.string(), status: statusSchema })),
  },
});

// ─── Summary ─────────────────────────────────────────────────────────────────
// Locally this uses llama3.1:8b through Ollama when it is running, and falls
// back to the Agent's canned provider when it is not.
const summarizer = new Agent(scope, 'summarizer', {
  inferenceOnly: true,
  model: { deployed: BedrockModels.FAST, local: OllamaModels.SMALL },
  maxLlmCalls: 2,
  maxToolIterations: false,
  systemPrompt: [
    'You summarize a conference talk for the person who attended it.',
    'You get the live transcript, which may contain recognition mistakes, and the attendee\'s own notes.',
    'Reply in plain text using exactly these three headings, each on its own line:',
    'Summary',
    'Takeaways',
    'Open questions',
    'Under Summary write two to four sentences. Under Takeaways and Open questions write lines that start with "- ".',
    'Open questions are things the notes or talk left unanswered that the attendee may want to follow up on.',
    'Use only what is in the transcript and notes. Do not invent names, numbers or claims.',
  ].join('\n'),
});

function clock(sec: number) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function promptFor(talk: Talk) {
  const transcript = talk.transcript.map((s) => `[${clock(s.at)}] ${s.text}`).join('\n');
  const notes = talk.notes.map((n) => `[${clock(n.at)}] ${n.text}`).join('\n');
  return [
    `Talk title: ${talk.title}`,
    talk.speaker ? `Speaker: ${talk.speaker}` : '',
    `Length: ${clock(talk.durationSec)}`,
    '',
    'Transcript:',
    transcript || '(no transcript was captured)',
    '',
    'My notes:',
    notes || '(no notes)',
  ].join('\n');
}

const summarize = new AsyncJob(scope, 'summarize', {
  batchSize: 1,
  maxBatchingWindowSeconds: 0,
  schema: z.object({ userId: z.string(), talkId: z.string() }),
  handler: async ({ userId, talkId }: { userId: string; talkId: string }) => {
    const talk = await talks.get({ userId, talkId });
    // At-least-once delivery: skip talks that already have an outcome.
    if (!talk || talk.status !== 'summarizing') return;
    try {
      if (talk.transcript.length === 0 && talk.notes.length === 0) {
        throw new Error('Nothing to summarize: no transcript or notes were saved.');
      }
      // inferenceOnly agents need the owner's id; it scopes the session to them.
      const result = await summarizer.stream(promptFor(talk), { userId });
      const done = await result.complete();
      const text = done.type === 'done' ? (done.text ?? '').trim() : '';
      if (!text) throw new Error('The model returned no summary.');
      const { error: _previousError, ...clean } = talk;
      await saveTalk({ ...clean, status: 'ready', summary: text });
      await rt.publish('talks', userId, { talkId, status: 'ready' });
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Summary failed.';
      await saveTalk({ ...talk, status: 'failed', error: message.slice(0, 300) });
      await rt.publish('talks', userId, { talkId, status: 'failed' });
    }
  },
});

// ─── Helpers ─────────────────────────────────────────────────────────────────
const AUDIO_TYPES = ['audio/webm', 'audio/mp4', 'audio/ogg'] as const;
type AudioType = (typeof AUDIO_TYPES)[number];

function audioExtension(type: AudioType) {
  return type === 'audio/mp4' ? 'm4a' : type === 'audio/ogg' ? 'ogg' : 'webm';
}

function cleanText(value: string, max: number) {
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

async function ownTalk(userId: string, talkId: string) {
  const talk = await talks.get({ userId, talkId });
  if (!talk) throw new ApiError('Talk not found', 404, { name: 'TalkNotFound' });
  return talk;
}

function sanitizeSegments(list: { at: number; text: string }[]) {
  return list
    .slice(0, MAX_SEGMENTS)
    .map((s) => ({ at: Math.max(0, Number(s.at) || 0), text: cleanText(String(s.text ?? ''), MAX_TEXT) }))
    .filter((s) => s.text.length > 0);
}

/** List view: drop the heavy fields. */
function summaryOf(t: Talk) {
  return {
    talkId: t.talkId,
    title: t.title,
    speaker: t.speaker,
    startedAt: t.startedAt,
    durationSec: t.durationSec,
    status: t.status,
    noteCount: t.notes.length,
    hasAudio: Boolean(t.audioKey),
  };
}

// ─── API ─────────────────────────────────────────────────────────────────────
export const api = new ApiNamespace(scope, 'api', (context) => ({
  /** Realtime channel for status changes on this user's talks. */
  async watchTalks() {
    const user = await auth.requireAuth(context);
    // `principal` binds the handle's tokens to this user.
    return rt.getChannel('talks', user.userId, { principal: user.userId });
  },

  async listTalks() {
    const user = await auth.requireAuth(context);
    const entries = await Array.fromAsync(talks.query({ where: { userId: { equals: user.userId } } }));
    const list = entries.map((e) => e.value);
    return list.sort((a, b) => b.startedAt - a.startedAt).map(summaryOf);
  },

  async getTalk(talkId: string) {
    const user = await auth.requireAuth(context);
    const talk = await ownTalk(user.userId, talkId);
    const audioUrl = talk.audioKey ? await recordings.getUrl(talk.audioKey, { expiresIn: 3600 }) : null;
    const { userId: _owner, audioKey: _key, ...rest } = talk;
    return { ...rest, audioUrl };
  },

  async startTalk(title: string, speaker: string) {
    const user = await auth.requireAuth(context);
    const cleanTitle = cleanText(title, MAX_TITLE);
    if (!cleanTitle) throw new ApiError('Give the talk a title', 400, { name: 'TitleRequired' });
    // Sortable, unguessable id: time prefix plus random suffix.
    const talkId = `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
    const talk: Talk = {
      userId: user.userId,
      talkId,
      title: cleanTitle,
      speaker: cleanText(speaker, MAX_TITLE),
      startedAt: Date.now(),
      durationSec: 0,
      status: 'recording',
      transcript: [],
      notes: [],
    };
    await saveTalk(talk);
    return { talkId };
  },

  /** Autosave while recording so a closed tab loses at most a few seconds. */
  async saveProgress(
    talkId: string,
    durationSec: number,
    transcript: { at: number; text: string }[],
    notes: { at: number; text: string }[],
  ) {
    const user = await auth.requireAuth(context);
    const talk = await ownTalk(user.userId, talkId);
    if (talk.status !== 'recording') return { saved: false };
    await saveTalk({
      ...talk,
      durationSec: Math.max(0, durationSec),
      transcript: sanitizeSegments(transcript),
      notes: sanitizeSegments(notes).slice(0, MAX_NOTES),
    });
    return { saved: true };
  },

  /** Short-lived upload link for the recording, written by the browser directly. */
  async getUploadUrl(talkId: string, contentType: string) {
    const user = await auth.requireAuth(context);
    await ownTalk(user.userId, talkId);
    const type = (AUDIO_TYPES as readonly string[]).includes(contentType)
      ? (contentType as AudioType)
      : 'audio/webm';
    const key = `audio/${encodeURIComponent(user.userId)}/${talkId}.${audioExtension(type)}`;
    const url = await recordings.putUrl(key, { expiresIn: 900, contentType: type });
    return { url, contentType: type };
  },

  /** Save the final state and queue the summary. */
  async finishTalk(
    talkId: string,
    durationSec: number,
    transcript: { at: number; text: string }[],
    notes: { at: number; text: string }[],
    audioType: string | null,
  ) {
    const user = await auth.requireAuth(context);
    const talk = await ownTalk(user.userId, talkId);
    const type = audioType && (AUDIO_TYPES as readonly string[]).includes(audioType)
      ? (audioType as AudioType)
      : null;
    const { summary: _oldSummary, error: _oldError, ...base } = talk;
    await saveTalk({
      ...base,
      durationSec: Math.max(0, durationSec),
      transcript: sanitizeSegments(transcript),
      notes: sanitizeSegments(notes).slice(0, MAX_NOTES),
      status: 'summarizing',
      ...(type
        ? { audioKey: `audio/${encodeURIComponent(user.userId)}/${talkId}.${audioExtension(type)}`, audioType: type }
        : {}),
    });
    await summarize.submit({ userId: user.userId, talkId });
    return { status: 'summarizing' as const };
  },

  async retrySummary(talkId: string) {
    const user = await auth.requireAuth(context);
    const talk = await ownTalk(user.userId, talkId);
    if (talk.status === 'recording') throw new ApiError('Stop the recording first', 409, { name: 'StillRecording' });
    const { error: _oldError, ...base } = talk;
    await saveTalk({ ...base, status: 'summarizing' });
    await summarize.submit({ userId: user.userId, talkId });
    return { status: 'summarizing' as const };
  },

  async renameTalk(talkId: string, title: string) {
    const user = await auth.requireAuth(context);
    const talk = await ownTalk(user.userId, talkId);
    const cleanTitle = cleanText(title, MAX_TITLE);
    if (!cleanTitle) throw new ApiError('Give the talk a title', 400, { name: 'TitleRequired' });
    await saveTalk({ ...talk, title: cleanTitle });
    return { title: cleanTitle };
  },

  async deleteTalk(talkId: string) {
    const user = await auth.requireAuth(context);
    const talk = await ownTalk(user.userId, talkId);
    if (talk.audioKey) await recordings.delete(talk.audioKey);
    await talks.delete({ userId: user.userId, talkId });
    return { deleted: true };
  },
}));
