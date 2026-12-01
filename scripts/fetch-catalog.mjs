/**
 * Download the re:Invent session catalog with your own Builder ID.
 *
 *   npm run catalog:fetch
 *
 * Runs on your machine only: the AWS Events API accepts sign-in callbacks on
 * localhost ports 8484-8489 (OAuth code flow with PKCE, no client secret).
 * The access token stays in this process and is sent only to api.awsevents.com.
 * The result is written to data/catalog.json, which is git-ignored. Import that
 * file from the Sessions page in the app.
 *
 * Docs: https://docs.aws.amazon.com/events/latest/devguide/auth-signing-in.html?trk=7fcac8e0-008e-4fe0-8e3d-f72d7381e919&sc_channel=el
 */
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';

const EVENT_ID = process.env.EVENT_ID ?? 'reinvent2026';
const CLIENT_ID = '7vmom55m1qstvq8i71ph127bfq';
const API = 'https://api.awsevents.com';
const AUTHORIZE = 'https://oauth.awsevents.com/oauth2/authorize';
const TOKEN = 'https://oauth.awsevents.com/oauth2/token';
const PORT = 8484;
const REDIRECT = `http://localhost:${PORT}/callback`;

const b64url = (buf) => buf.toString('base64url');

function openBrowser(url) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).unref();
}

function waitForCode(state) {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', REDIRECT);
      if (url.pathname !== '/callback') {
        res.writeHead(404).end();
        return;
      }
      const ok = url.searchParams.get('state') === state && url.searchParams.get('code');
      res.writeHead(ok ? 200 : 400, { 'content-type': 'text/plain' });
      res.end(ok ? 'Signed in. You can close this tab and go back to the terminal.' : 'Sign-in failed.');
      server.close();
      if (ok) resolve(url.searchParams.get('code'));
      else reject(new Error(url.searchParams.get('error_description') ?? 'State mismatch or missing code'));
    });
    server.on('error', reject);
    // Loopback only, never reachable from other machines.
    server.listen(PORT, '127.0.0.1');
  });
}

async function signIn() {
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const state = b64url(randomBytes(16));
  const url = new URL(AUTHORIZE);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    scope: 'openid email events/access',
    identity_provider: 'AWSBuilderID',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  }).toString();

  const pending = waitForCode(state);
  console.log('Opening your browser to sign in with your Builder ID...');
  console.log(`If it does not open, visit:\n${url}\n`);
  openBrowser(url.toString());
  const code = await pending;

  const res = await fetch(TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      code,
      code_verifier: verifier,
    }),
  });
  if (!res.ok) throw new Error(`Token exchange failed: ${res.status}`);
  const json = await res.json();
  return json.access_token;
}

async function getJson(path, token) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(`${API}${path}`, { headers: { authorization: `Bearer ${token}` } });
    if (res.status === 429) {
      // Quota is per minute; Retry-After is the time left in the current minute.
      const wait = Number(res.headers.get('retry-after') ?? 5);
      console.log(`Throttled, waiting ${wait}s`);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    if (res.status === 403) throw new Error('Signed in, but this Builder ID is not registered for the event.');
    if (!res.ok) throw new Error(`${path} returned ${res.status}`);
    return res.json();
  }
  throw new Error(`${path} was throttled too many times`);
}

const token = await signIn();
const sessions = [];
let nextToken;
let total;
do {
  const qs = new URLSearchParams();
  if (nextToken) qs.set('nextToken', nextToken);
  const page = await getJson(`/v1/events/${EVENT_ID}/sessions${qs.size ? `?${qs}` : ''}`, token);
  total ??= page.totalCount;
  sessions.push(...(page.items ?? page.sessions ?? []));
  nextToken = page.nextToken;
  process.stdout.write(`\r${sessions.length}${total ? ` / ${total}` : ''} sessions`);
  // Pages can be short. Only a missing nextToken ends the walk.
} while (nextToken);

await mkdir('data', { recursive: true });
await writeFile('data/catalog.json', JSON.stringify(sessions));
console.log(`\nSaved ${sessions.length} sessions to data/catalog.json`);
if (sessions[0]) console.log('First session fields:', Object.keys(sessions[0]).join(', '));
