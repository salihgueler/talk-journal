/**
 * Checks a deployed talk journal end to end in headless Chrome: sign up, sign in, record a talk
 * with a fake microphone, stop, and wait for the Bedrock summary. Fails on any console error,
 * and reports whether the summary's status change arrived over the Realtime WebSocket.
 *
 * Cognito emails the sign-up code, so the script confirms the new test user with
 * `aws cognito-idp admin-confirm-sign-up` (needs AWS credentials for the stack's account).
 *
 * Usage: USER_POOL_ID=<id> [POOL_REGION=us-east-1] node scripts/verify-live.mjs <url> [output-dir]
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.argv[2];
const out = process.argv[3] ?? 'live-shots';
const poolId = process.env.USER_POOL_ID;
const poolRegion = process.env.POOL_REGION ?? 'us-east-1';
if (!BASE || !poolId) {
  console.error('Usage: USER_POOL_ID=<id> node scripts/verify-live.mjs <url> [output-dir]');
  process.exit(2);
}
mkdirSync(out, { recursive: true });

const errors = [];
const wsFrames = [];
const email = `live-${Date.now()}@example.com`;
const password = 'TestPass123!';

const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});

async function shot(page, name) {
  const path = join(out, `${name}.png`);
  await page.waitForTimeout(900);
  await page.screenshot({ path, fullPage: false });
  console.log('SHOT', path);
}

const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'] });
const page = await context.newPage();
try {
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('requestfailed', (r) => {
    const reason = r.failure()?.errorText ?? '';
    // Chrome aborts an <audio> range request when the element's src is replaced (the page
    // refetches the talk with a new presigned URL) or the page closes. That is not a failure.
    if (r.resourceType() === 'media' && reason === 'net::ERR_ABORTED') return;
    errors.push(`request failed: ${r.method()} ${r.url().split('?')[0]} ${reason}`);
  });
  page.on('websocket', (ws) => {
    console.log('WS open', ws.url().split('?')[0]);
    ws.on('framereceived', (f) => { if (typeof f.payload === 'string') wsFrames.push(f.payload); });
  });

  // The signed-out state renders several actions with the same fields, so scope by action.
  const action = (name) => page.getByTestId(`authenticator-action-${name}`);

  await page.goto(BASE);
  await action('signIn').getByTestId('authenticator-username').waitFor({ timeout: 30000 });
  await shot(page, '1-signin');

  // Sign up through the real form. Cognito emails the 6-digit code to the address,
  // which this script cannot read, so it confirms the user with the admin API instead.
  await page.getByRole('button', { name: 'Create an account' }).click();
  const signUp = action('signUp');
  await signUp.getByTestId('authenticator-username').waitFor();
  await signUp.getByTestId('authenticator-username').fill(email);
  await signUp.getByTestId('authenticator-password').fill(password);
  await signUp.getByTestId('authenticator-submit').click();
  const code = action('confirmSignUp').getByTestId('authenticator-code');
  const refused = page.getByTestId('authenticator-error');
  await code.or(refused).first().waitFor({ timeout: 30000 });
  await shot(page, '2-after-signup');
  const aws = (...args) => execFileSync('aws', ['cognito-idp', ...args, '--user-pool-id', poolId, '--region', poolRegion]);
  if (await code.isVisible()) {
    aws('admin-confirm-sign-up', '--username', email);
    console.log('SIGNUP ok, confirmed with admin-confirm-sign-up', email);
  } else {
    // A pool with self sign-up turned off (AllowAdminCreateUserOnly) answers "Not authorized".
    // Create the test user the admin way so the rest of the app can still be checked.
    console.log('SIGNUP refused:', JSON.stringify(await refused.allInnerTexts()));
    aws('admin-create-user', '--username', email, '--message-action', 'SUPPRESS',
      '--user-attributes', 'Name=email,Value=' + email, 'Name=email_verified,Value=true');
    aws('admin-set-user-password', '--username', email, '--password', password, '--permanent');
    console.log('ADMIN_CREATED', email);
  }

  // Sign in with the confirmed account.
  await page.goto(BASE);
  await page.reload();
  const signIn = action('signIn');
  await signIn.getByTestId('authenticator-username').waitFor({ timeout: 30000 });
  await signIn.getByTestId('authenticator-username').fill(email);
  await signIn.getByTestId('authenticator-password').fill(password);
  await signIn.getByTestId('authenticator-submit').click();
  await page.getByRole('heading', { name: 'Which talk are you in?' }).waitFor({ timeout: 30000 });
  await shot(page, '3-home');

  // Start a talk, record with the fake microphone, add a note, stop.
  await page.getByLabel('Talk title').fill('Live check: event-driven systems');
  await page.getByLabel('Speaker (optional)').fill('Ana Silva');
  await page.getByRole('button', { name: 'Open the recorder' }).click();
  await page.getByRole('button', { name: 'Record' }).waitFor();
  await page.getByRole('button', { name: 'Record' }).click();
  await page.waitForTimeout(6000);
  const note = page.getByLabel(/Note at/);
  await note.fill('Page on message age, not queue depth. Retry with jitter and a dead-letter queue.');
  await note.press('Enter');
  await page.waitForTimeout(3000);
  await shot(page, '4-recording');
  await page.getByRole('button', { name: 'Stop and summarize' }).click();
  await page.getByText('Writing your summary').waitFor({ timeout: 30000 });
  await shot(page, '5-summarizing');

  // The summary page updates by itself (Realtime, with a 5 s poll as backup).
  await page.locator('.overview').waitFor({ timeout: 180000 });
  await shot(page, '6-summary');
  await page.screenshot({ path: join(out, '6-summary-full.png'), fullPage: true });
  console.log('SUMMARY', (await page.locator('.overview').innerText()).slice(0, 400));
  // The recording was uploaded to a presigned URL; its metadata must load from the bucket.
  await page.waitForFunction(() => (document.querySelector('audio')?.readyState ?? 0) >= 1, null, { timeout: 30000 });
  const duration = await page.locator('audio').evaluate((el) => el.duration);
  console.log('AUDIO_LOADED duration', duration);
} catch (e) {
  // Leave evidence of where it stopped: a screenshot, the form's error and the console so far.
  await page.screenshot({ path: join(out, 'failed.png'), fullPage: true }).catch(() => {});
  const shown = await page.getByTestId('authenticator-error').allInnerTexts().catch(() => []);
  console.log('FAILED_AT', page.url(), 'AUTH_ERROR', JSON.stringify(shown));
  console.log('CONSOLE_SO_FAR', JSON.stringify(errors));
  throw e;
} finally {
  await browser.close();
}

const ready = wsFrames.filter((f) => f.includes('"ready"'));
console.log('WS_FRAMES', wsFrames.length, 'READY_FRAMES', ready.length);
if (ready[0]) console.log('WS_READY_SAMPLE', ready[0].slice(0, 300));
console.log(errors.length ? `CONSOLE_ERRORS\n${errors.join('\n')}` : 'CONSOLE_ERRORS none');
process.exit(errors.length ? 1 : 0);
