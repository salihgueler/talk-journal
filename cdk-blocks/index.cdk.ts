import * as cdk from 'aws-cdk-lib';

import { BlocksStack, BlocksPresets } from 'aws-cdk-blocks/cdk';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { getStackName } from 'aws-cdk-blocks/scripts';
import { WEB_ORIGINS } from './web-origins.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const app = new cdk.App();

const sandboxMode = app.node.tryGetContext('sandboxMode') === 'true';
const projectRoot = app.node.tryGetContext('projectRoot') || process.cwd();

// This stack is the backend only. The web app is hosted on Amplify Gen 3 (amplify.jsonc),
// so there is no Hosting construct here, and the browser calls the API cross-origin:
// the Amplify origin goes in the CORS allowlist next to the preset's own entries.
const presets = sandboxMode ? BlocksPresets.sandbox : BlocksPresets.production;

const stackName = getStackName({ sandbox: sandboxMode, projectRoot });
export const blocksStack = await BlocksStack.create(app, stackName, {
  backendHandlerPath: join(__dirname, 'index.handler.ts'),
  backendCDKPath: join(__dirname, 'index.ts'),
  defaults: {
    ...presets,
    allowedOrigins: [...presets.allowedOrigins, ...WEB_ORIGINS],
  },
});
