import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { existsSync, readFileSync } from 'node:fs';

/**
 * For the Amplify build only (`npm run build:amplify`, which sets BLOCKS_STAGE=production).
 *
 * The CDK Blocks browser client finds its API by fetching /.blocks-sandbox/config.json from the
 * page's own origin. The Hosting construct serves that file; Amplify does not, so this plugin
 * writes it into the build as blocks-config.json, and a rewrite in amplify.jsonc serves it at
 * the dotted path. The API URL comes from TALK_JOURNAL_API_URL, else from the file that
 * `npm run deploy` writes (.cdk-blocks-sandbox/config.production.json).
 */
function blocksApiConfig(): Plugin {
  const stage = process.env.BLOCKS_STAGE;
  return {
    name: 'talk-journal:blocks-api-config',
    apply: 'build',
    generateBundle() {
      if (stage !== 'production') return;
      let apiUrl = process.env.TALK_JOURNAL_API_URL ?? '';
      const deployed = '.cdk-blocks-sandbox/config.production.json';
      if (!apiUrl && existsSync(deployed)) {
        const parsed: unknown = JSON.parse(readFileSync(deployed, 'utf8'));
        if (typeof parsed === 'object' && parsed !== null && 'apiUrl' in parsed && typeof parsed.apiUrl === 'string') {
          apiUrl = parsed.apiUrl;
        }
      }
      if (!/^https:\/\//.test(apiUrl)) {
        this.error(`No production API URL. Run \`npm run deploy\` first, or set TALK_JOURNAL_API_URL (got "${apiUrl}").`);
      }
      this.emitFile({
        type: 'asset',
        fileName: 'blocks-config.json',
        source: `${JSON.stringify({ apiUrl, environment: 'production' }, null, 2)}\n`,
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), blocksApiConfig()],
  resolve: {
    conditions: ['browser']
  },
  build: {
    outDir: 'dist'
  }
});
