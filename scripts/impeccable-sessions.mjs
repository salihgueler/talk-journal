/**
 * Runs `impeccable detect` against the Pick sessions screen of the local app:
 * empty, with the catalog imported, and with picks.
 *
 * Needs `npm run dev` running and Google Chrome installed.
 * Usage: node scripts/impeccable-sessions.mjs [base-url] [width] [height]
 */
import { chromium } from 'playwright';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { readFileSync } from 'node:fs';
import { getLastAuthCode } from 'aws-cdk-blocks/utils';

const BASE = process.argv[2] ?? 'http://localhost:3000';
const width = Number(process.argv[3] ?? 1440);
const height = Number(process.argv[4] ?? 900);
const PORT = 9334;
const target = new URL(BASE).host;

const browser = await chromium.launch({ channel: 'chrome', args: [`--remote-debugging-port=${PORT}`] });
const page = await (await browser.newContext({ viewport: { width, height } })).newPage();

let failures = 0;
function scan(label) {
  const r = spawnSync('./node_modules/.bin/impeccable', ['detect', '--cdp', String(PORT), '--target', target], { encoding: 'utf8' });
  if (r.status === 2) failures++;
  console.log(`\n=== ${label} @ ${width}x${height}: exit ${r.status}\n${`${r.stdout}${r.stderr}`.trim()}`);
}

const email = `imp-${Date.now()}@example.com`;
const action = (name) => page.getByTestId(`authenticator-action-${name}`);
await page.goto(BASE);
if (process.env.EMAIL && process.env.PASSWORD_FILE) {
  // An existing account with the catalog and ratings: refresh its picks and scan that state.
  await action('signIn').getByTestId('authenticator-username').fill(process.env.EMAIL);
  await action('signIn').getByTestId('authenticator-password').fill(readFileSync(process.env.PASSWORD_FILE, 'utf8').trim());
  await action('signIn').getByTestId('authenticator-submit').click();
  await page.getByRole('heading', { name: 'Which talk are you in?' }).waitFor({ timeout: 30000 });
  await page.goto(`${BASE}/#/sessions`);
  await page.getByRole('button', { name: /Find my picks|Refresh picks/ }).click();
  await page.getByRole('button', { name: /Find my picks|Refresh picks/ }).waitFor({ timeout: 180000 });
  await page.getByTestId('picks-list').locator('li.session').first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(900);
  console.log('REASONS', JSON.stringify(await page.locator('.session-reason').allInnerTexts()));
  scan('sessions, with picks (existing account)');
  await browser.close();
  console.log(`\nSTATES_WITH_FINDINGS ${failures}`);
  process.exit(failures ? 2 : 0);
}
await page.getByRole('button', { name: 'Create an account' }).click();
await action('signUp').getByTestId('authenticator-username').fill(email);
await action('signUp').getByTestId('authenticator-password').fill('TestPass123!');
await action('signUp').getByTestId('authenticator-submit').click();
await action('confirmSignUp').getByTestId('authenticator-code').fill(await getLastAuthCode(email));
await action('confirmSignUp').getByTestId('authenticator-submit').click();
await page.getByRole('heading', { name: 'Which talk are you in?' }).waitFor({ timeout: 30000 });

await page.goto(`${BASE}/#/sessions`);
await page.getByRole('heading', { name: 'Import the catalog' }).waitFor({ timeout: 30000 });
await page.waitForTimeout(900);
scan('sessions, empty');

await page.getByTestId('catalog-file').setInputFiles(resolve('data/catalog.json'));
await page.getByText(/^Imported \d+ sessions/).waitFor({ timeout: 120000 });
await page.waitForTimeout(900);
scan('sessions, catalog imported');

await page.getByLabel('Search sessions').fill('lambda');
await page.waitForTimeout(1500);
await page.getByTestId('session-list').locator('li.session').first().getByRole('button', { name: 'Definitely my style', exact: true }).click();
await page.waitForTimeout(1500);
await page.getByRole('button', { name: 'Find my picks' }).click();
await page.getByTestId('picks-list').locator('li.session').first().waitFor({ timeout: 420000 }).catch(async (e) => {
  await page.screenshot({ path: join(tmpdir(), 'impeccable-failed.png'), fullPage: true });
  console.log('PICKS_PAGE', (await page.locator('.picks').innerText()).slice(0, 500));
  throw e;
});
await page.waitForTimeout(900);
scan('sessions, with picks');

await browser.close();
console.log(`\nSTATES_WITH_FINDINGS ${failures}`);
process.exit(failures ? 2 : 0);
