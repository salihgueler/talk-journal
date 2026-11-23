/**
 * Drives the local app in Chrome and saves screenshots of every screen at desktop and phone width.
 *
 * Needs `npm run dev` running and Google Chrome installed.
 * Usage: node scripts/verify-ui.mjs <output-dir>
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const BASE = 'http://localhost:3000';
const out = process.argv[2] ?? 'ui-shots';
mkdirSync(out, { recursive: true });

const errors = [];
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
});

/** JSON-RPC call through the page so it carries the session cookie (test seeding only). */
async function rpc(page, method, params) {
  return page.evaluate(async ({ method, params }) => {
    const res = await fetch('/cdk-blocks/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method, params, id: Date.now() }),
    });
    const body = await res.json();
    if (body.error) throw new Error(JSON.stringify(body.error));
    return body.result;
  }, { method, params });
}

async function shot(page, name) {
  await page.waitForTimeout(900); // let the page wipe finish
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: false });
  console.log('SHOT', join(out, `${name}.png`));
}

async function run(width, height, tag) {
  const context = await browser.newContext({ viewport: { width, height }, permissions: ['microphone'] });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`[${tag}] ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`[${tag}] ${e.message}`));

  await page.goto(BASE);
  await page.waitForSelector('[data-testid="authenticator-username"]', { timeout: 15000 });
  await shot(page, `${tag}-1-signin`);

  // Create an account through the real Authenticator form.
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByRole('button', { name: 'Create account' }).waitFor();
  await page.getByTestId('authenticator-username').fill(`ui-${tag}-${Date.now()}@example.com`);
  await page.getByTestId('authenticator-password').fill('TestPass123!');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('heading', { name: 'Which talk are you in?' }).waitFor({ timeout: 15000 });
  await shot(page, `${tag}-2-home-empty`);

  // Seed one finished talk with a transcript so the history and summary have content.
  const seeded = await rpc(page, 'api.startTalk', ['Cold starts are a product decision', 'Priya Raman']);
  const lines = [
    [12, 'Most teams treat cold starts as a platform problem they can only wait out.'],
    [95, 'We started measuring them per user journey instead of per function.'],
    [188, 'Checkout could not afford a slow first request, the admin pages could.'],
    [301, 'So we paid for warm capacity only on the two paths where people were waiting.'],
  ].map(([at, text]) => ({ at, text }));
  const seededNotes = [{ at: 96, text: 'Measure per journey, not per function. Try on our checkout.' }];
  await rpc(page, 'api.finishTalk', [seeded.talkId, 1620, lines, seededNotes, null]);

  // Start a talk from the form.
  await page.goto(`${BASE}/#/`);
  await page.getByLabel('Talk title').fill('Event-driven systems that let you sleep');
  await page.getByLabel('Speaker (optional)').fill('Ana Silva');
  await page.getByRole('button', { name: 'Open the recorder' }).click();
  await page.getByRole('button', { name: 'Record' }).waitFor();
  await shot(page, `${tag}-3-recorder-ready`);

  await page.getByRole('button', { name: 'Record' }).click();
  await page.waitForTimeout(2500);
  const note = page.getByLabel(/Note at/);
  await note.fill('Page on message age, not queue depth. Check our alarms Monday.');
  await note.press('Enter');
  await page.waitForTimeout(1500);
  await shot(page, `${tag}-4-recorder-live`);

  await page.getByRole('button', { name: 'Stop and summarize' }).click();
  await page.getByText('Writing your summary').waitFor({ timeout: 20000 });
  await shot(page, `${tag}-5-summarizing`);

  // The seeded talk has a real transcript, so its summary is the one worth looking at.
  await page.goto(`${BASE}/#/talk/${encodeURIComponent(seeded.talkId)}`);
  await page.locator('.overview').waitFor({ timeout: 120000 });
  await shot(page, `${tag}-6-summary`);
  await page.screenshot({ path: join(out, `${tag}-6-summary-full.png`), fullPage: true });

  await page.goto(`${BASE}/#/`);
  await page.locator('.stub').first().waitFor();
  await page.locator('.stub').first().hover();
  await shot(page, `${tag}-7-home-list`);

  // Opening the recorder and leaving without recording must not leave a row behind.
  const before = await page.locator('.stub').count();
  await page.getByLabel('Talk title').fill('Opened by mistake');
  await page.getByRole('button', { name: 'Open the recorder' }).click();
  await page.getByRole('button', { name: 'Record' }).waitFor();
  await page.getByRole('link', { name: 'All talks' }).click();
  await page.getByRole('heading', { name: 'Which talk are you in?' }).waitFor();
  await page.waitForTimeout(1200);
  await page.reload();
  await page.locator('.stub').first().waitFor();
  const after = await page.locator('.stub').count();
  if (after !== before) errors.push(`[${tag}] unused talk was kept: ${before} rows before, ${after} after`);
  if (await page.getByText('Opened by mistake').count()) errors.push(`[${tag}] unused talk still listed`);
  await context.close();
}

try {
  await run(1440, 900, 'desktop');
  await run(390, 844, 'mobile');
} finally {
  await browser.close();
}
console.log(errors.length ? `CONSOLE_ERRORS\n${errors.join('\n')}` : 'CONSOLE_ERRORS none');
