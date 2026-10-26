/**
 * Records the core flow as video (Playwright recordVideo) with a fake microphone,
 * so the level meter and live transcript move as they would with a real mic.
 * Usage: node scripts/record-demo.mjs <scenario.mjs> <out-dir>
 */
import { chromium } from 'playwright';
import { mkdirSync, renameSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [scenarioPath, outDir] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const scenario = (await import(pathToFileURL(resolve(scenarioPath)).href)).default;

const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  permissions: ['microphone'],
  recordVideo: { dir: outDir, size: { width: 1280, height: 800 } },
});
const page = await context.newPage();
await page.goto('http://localhost:3000/');
await page.getByRole('button', { name: 'Create an account' }).waitFor();
await page.waitForTimeout(600);
await scenario(page);
const video = page.video();
await context.close();
await browser.close();
const target = join(outDir, 'flow.webm');
renameSync(await video.path(), target);
console.log('WEBM', target);
