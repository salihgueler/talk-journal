/**
 * Runs `impeccable detect` against every signed-in screen of the local app.
 *
 * impeccable can't sign in by itself, so this opens Chrome with a DevTools port,
 * signs up, walks to each state, and scans the page in place through --cdp.
 * Needs `npm run dev` running and Google Chrome installed.
 * Usage: node scripts/impeccable-states.mjs [width] [height]
 */
import { chromium } from 'playwright';
import { spawnSync } from 'node:child_process';

const BASE = 'http://localhost:3000';
const PORT = 9333;
const width = Number(process.argv[2] ?? 1440);
const height = Number(process.argv[3] ?? 900);

const browser = await chromium.launch({
  channel: 'chrome',
  args: [`--remote-debugging-port=${PORT}`, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const context = await browser.newContext({ viewport: { width, height }, permissions: ['microphone'] });
const page = await context.newPage();

let failures = 0;
function scan(label) {
  const r = spawnSync('./node_modules/.bin/impeccable', ['detect', '--cdp', String(PORT), '--target', 'localhost:3000'], { encoding: 'utf8' });
  const text = `${r.stdout}${r.stderr}`.trim();
  const findings = r.status === 2;
  if (findings) failures++;
  console.log(`\n=== ${label} @ ${width}x${height}: exit ${r.status}\n${text}`);
}

await page.goto(BASE);
await page.getByRole('button', { name: 'Create an account' }).waitFor();
scan('sign in');

await page.getByRole('button', { name: 'Create an account' }).click();
await page.getByTestId('authenticator-username').fill(`imp-${Date.now()}@example.com`);
await page.getByTestId('authenticator-password').fill('TestPass123!');
await page.getByRole('button', { name: 'Create account' }).click();
await page.getByRole('heading', { name: 'Which talk are you in?' }).waitFor();
await page.waitForTimeout(900);
scan('home, empty');

await page.getByLabel('Talk title').fill('Cold starts are a product decision');
await page.getByRole('button', { name: 'Open the recorder' }).click();
await page.getByRole('button', { name: 'Record' }).waitFor();
await page.waitForTimeout(900);
scan('recorder, ready');

await page.getByRole('button', { name: 'Record' }).click();
await page.getByRole('button', { name: 'Stop and summarize' }).waitFor();
const note = page.getByLabel(/Note at/);
await note.fill('Measure per journey, not per function.');
await note.press('Enter');
await page.waitForTimeout(1500);
scan('recorder, live');

await page.getByRole('button', { name: 'Stop and summarize' }).click();
await page.getByText('Writing your summary').waitFor({ timeout: 20000 });
await page.waitForTimeout(900);
scan('talk, writing summary');

await page.locator('.overview, .failed').first().waitFor({ timeout: 120000 });
scan('talk, summary ready');

await page.goto(`${BASE}/#/`);
await page.locator('.stub').first().waitFor();
await page.waitForTimeout(900);
scan('home, with talks');

await browser.close();
console.log(`\nSTATES_WITH_FINDINGS ${failures}`);
process.exit(failures ? 2 : 0);
