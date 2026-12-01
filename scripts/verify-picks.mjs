/**
 * Checks session picks and the recorder end to end in headless Chrome, signed in as an
 * existing account: import the catalog (if the account has fewer sessions than the file),
 * rate sessions with all three ratings, ask for picks, and check that they come back with
 * reasons and skip rated sessions. Then it records a short talk, waits for the summary and
 * deletes that test talk. Fails on any console error.
 *
 * Self sign-up is off on the deployed pool, so the account must exist. Locally, set
 * SIGNUP=1 to create a throwaway account (the code comes from the local mock).
 *
 * Usage: EMAIL=<email> PASSWORD_FILE=<path> CATALOG=data/catalog.json \
 *          node scripts/verify-picks.mjs <url> [output-dir]
 */
import { chromium } from 'playwright';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const BASE = process.argv[2];
const out = process.argv[3] ?? 'picks-shots';
const signup = process.env.SIGNUP === '1';
const email = process.env.EMAIL ?? (signup ? `picks-${Date.now()}@example.com` : '');
const password = process.env.PASSWORD_FILE ? readFileSync(process.env.PASSWORD_FILE, 'utf8').trim() : (signup ? 'TestPass123!' : '');
const catalogPath = resolve(process.env.CATALOG ?? 'data/catalog.json');
if (!BASE || !email || !password) {
  console.error('Usage: EMAIL=<email> PASSWORD_FILE=<path> node scripts/verify-picks.mjs <url> [output-dir]');
  process.exit(2);
}
mkdirSync(out, { recursive: true });
const catalogSize = JSON.parse(readFileSync(catalogPath, 'utf8')).length;

const errors = [];
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});

async function shot(page, name, fullPage = false) {
  const path = join(out, `${name}.png`);
  await page.waitForTimeout(900);
  await page.screenshot({ path, fullPage });
  console.log('SHOT', path);
}

const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'] });
const page = await context.newPage();
page.on('dialog', (d) => void d.accept());
try {
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('requestfailed', (r) => {
    const reason = r.failure()?.errorText ?? '';
    if (r.resourceType() === 'media' && reason === 'net::ERR_ABORTED') return;
    errors.push(`request failed: ${r.method()} ${r.url().split('?')[0]} ${reason}`);
  });

  const action = (name) => page.getByTestId(`authenticator-action-${name}`);
  await page.goto(BASE);
  await action('signIn').getByTestId('authenticator-username').waitFor({ timeout: 30000 });

  if (signup) {
    const { getLastAuthCode } = await import('aws-cdk-blocks/utils');
    await page.getByRole('button', { name: 'Create an account' }).click();
    await action('signUp').getByTestId('authenticator-username').fill(email);
    await action('signUp').getByTestId('authenticator-password').fill(password);
    await action('signUp').getByTestId('authenticator-submit').click();
    const code = action('confirmSignUp').getByTestId('authenticator-code');
    await code.waitFor({ timeout: 30000 });
    await code.fill(await getLastAuthCode(email));
    await action('confirmSignUp').getByTestId('authenticator-submit').click();
  } else {
    await action('signIn').getByTestId('authenticator-username').fill(email);
    await action('signIn').getByTestId('authenticator-password').fill(password);
    await action('signIn').getByTestId('authenticator-submit').click();
  }
  await page.getByRole('heading', { name: 'Which talk are you in?' }).waitFor({ timeout: 30000 });
  console.log('SIGNED_IN');

  // ── Session picks ──
  await page.getByRole('link', { name: 'Pick sessions' }).click();
  await page.getByRole('heading', { name: 'Pick your sessions' }).waitFor();
  const counts = page.getByTestId('rating-counts');
  const importBox = page.getByRole('heading', { name: 'Import the catalog' });
  await counts.or(importBox).first().waitFor({ timeout: 30000 });
  const sessionCount = async () => Number(((await counts.innerText().catch(() => '0')).match(/^(\d+)/) ?? ['', '0'])[1]);
  if (await importBox.isVisible() || (await sessionCount()) < catalogSize) {
    await shot(page, 'sessions-empty');
    const started = Date.now();
    await page.getByTestId('catalog-file').setInputFiles(catalogPath);
    await page.getByText(/^Imported \d+ sessions/).waitFor({ timeout: 600000 });
    console.log('IMPORT', await page.getByText(/^Imported \d+ sessions/).innerText(), `${Math.round((Date.now() - started) / 1000)}s`);
  }
  await counts.waitFor({ timeout: 30000 });
  const total = await sessionCount();
  console.log('SESSIONS', total, 'FILE', catalogSize);
  if (total < catalogSize) throw new Error(`only ${total} of ${catalogSize} sessions imported`);

  // Rate two sessions with each rating, from searches that pull in different subjects.
  const plan = [
    ['serverless', 'Definitely my style'],
    ['lambda', 'Definitely my style'],
    ['agent', 'My style'],
    ['kiro', 'My style'],
    ['mainframe', 'Not my style'],
    ['sap', 'Not my style'],
  ];
  const search = page.getByLabel('Search sessions');
  const list = page.getByTestId('session-list');
  const rated = [];
  for (const [words, label] of plan) {
    await search.fill(words);
    await page.waitForTimeout(1500);
    const first = list.locator('li.session').first();
    await first.waitFor({ timeout: 30000 });
    const id = await first.getAttribute('data-session-id');
    const title = await first.locator('.session-title').innerText();
    await first.getByRole('button', { name: label, exact: true }).click();
    await page.waitForTimeout(1500);
    rated.push(id);
    console.log('RATED', label, id, title);
  }
  await search.fill('');
  await page.waitForTimeout(1500);
  console.log('COUNTS', await counts.innerText());
  await shot(page, 'sessions');

  const ask = page.getByRole('button', { name: /Find my picks|Refresh picks/ });
  const started = Date.now();
  await ask.click();
  await page.getByRole('button', { name: 'Thinking…' }).waitFor({ timeout: 15000 }).catch(() => {});
  await page.getByRole('button', { name: /Find my picks|Refresh picks/ }).waitFor({ timeout: 180000 });
  const picks = page.getByTestId('picks-list').locator('li.session');
  await picks.first().waitFor({ timeout: 30000 });
  console.log('PICKS_SECONDS', Math.round((Date.now() - started) / 1000));
  const fallback = await page.getByText('The agent did not answer').isVisible();
  console.log('PICKS_SOURCE', fallback ? 'fallback' : 'agent');
  const ids = await picks.evaluateAll((els) => els.map((el) => el.getAttribute('data-session-id')));
  const reasons = await picks.locator('.session-reason').allInnerTexts();
  const titles = await picks.locator('.session-title').allInnerTexts();
  titles.forEach((t, i) => console.log('PICK', ids[i], '|', t, '|', reasons[i]));
  const overlap = ids.filter((id) => rated.includes(id));
  console.log('PICKS', ids.length, 'REASONS', reasons.filter(Boolean).length, 'OVERLAP_WITH_RATED', overlap.length);
  await page.getByRole('heading', { name: 'Your picks' }).scrollIntoViewIfNeeded();
  await shot(page, 'picks');
  await page.screenshot({ path: join(out, 'picks-full.png'), fullPage: true });
  if (fallback && process.env.ALLOW_FALLBACK !== '1') throw new Error('picks came from the fallback, not the agent');
  if (overlap.length) throw new Error(`picks include rated sessions: ${overlap.join(', ')}`);
  if (reasons.filter(Boolean).length !== ids.length) throw new Error('a pick has no reason');

  // ── Recorder + summary (the main demo) ──
  await page.getByRole('link', { name: 'All talks' }).click();
  await page.getByRole('heading', { name: 'Which talk are you in?' }).waitFor({ timeout: 30000 });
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
  await page.getByRole('button', { name: 'Stop and summarize' }).click();
  await page.getByText('Writing your summary').waitFor({ timeout: 30000 });
  await page.locator('.overview').waitFor({ timeout: 180000 });
  await shot(page, 'summary');
  console.log('SUMMARY', (await page.locator('.overview').innerText()).slice(0, 300).replace(/\n/g, ' / '));
  await page.waitForFunction(() => (document.querySelector('audio')?.readyState ?? 0) >= 1, null, { timeout: 30000 });
  console.log('AUDIO_LOADED', await page.locator('audio').evaluate((el) => el.duration));

  // Delete only the talk this script made.
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('heading', { name: 'Which talk are you in?' }).waitFor({ timeout: 30000 });
  console.log('TEST_TALK_DELETED');
} catch (e) {
  await page.screenshot({ path: join(out, 'failed.png'), fullPage: true }).catch(() => {});
  console.log('FAILED_AT', page.url());
  console.log('CONSOLE_SO_FAR', JSON.stringify(errors));
  throw e;
} finally {
  await browser.close();
}

console.log(errors.length ? `CONSOLE_ERRORS\n${errors.join('\n')}` : 'CONSOLE_ERRORS none');
process.exit(errors.length ? 1 : 0);
