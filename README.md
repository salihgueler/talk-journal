# Talk journal

Record a conference talk from your laptop, type notes as it runs, and get an AI summary with takeaways and open questions when you press stop. Built with AWS Blocks, React, Vite and TypeScript.

## Run it locally

```bash
npm install
npm run dev          # http://localhost:3000
```

No AWS account is needed for local development. Every Building Block runs as a local mock and saves its data to `.cdk-blocks/local/data/` (delete the folder to start over).

The summary comes from the Agent Building Block. Locally it uses `llama3.1:8b` through [Ollama](https://ollama.com/) when Ollama is running (`ollama pull llama3.1:8b`), and falls back to the Agent's canned mock reply when it is not.

## How it works

| Feature | Building Block |
|---|---|
| Sign in | Auth |
| Talks, transcripts and notes | KVStore |
| Audio recordings | FileBucket (the browser uploads straight to a short-lived link) |
| Summary runs after you press stop | AsyncJob |
| The model that writes the summary | Agent (`inferenceOnly`) |
| "Summary ready" in the open tab | Realtime |

The live transcript uses the browser's Web Speech API, so it depends on the browser: Chrome and Edge support it, Firefox does not. Audio still records everywhere, and notes always work.

- `cdk-blocks/index.ts` is the whole backend.
- `src/pages/` holds the three screens: talk list, recorder, talk view.
- `src/lib/mic.ts` and `src/lib/speech.ts` wrap the microphone and speech recognition.

## Checks

```bash
npm run typecheck
npm run test:e2e                        # API end to end, starts the dev server if needed
node scripts/verify-ui.mjs ui-shots     # drives every screen in Chrome, saves screenshots
node scripts/impeccable-states.mjs      # impeccable detect on every signed-in screen
```

The two `scripts/` checks need `npm run dev` running and Google Chrome installed.

## Deploy

```bash
npm run sandbox      # your own test environment in AWS
npm run deploy       # long-lived environment
```

Deploying needs AWS credentials. In AWS the summary uses Amazon Bedrock (`BedrockModels.FAST`), so each summary costs model tokens.

## Things to know

- Ask a speaker before you record them. The app does not ask for you.
- Auth confirms the email with a 6-digit code at sign-up. Locally the code is printed by the dev server; deployed, Cognito emails it (at most 50 emails a day with its default sender).
- Long talks produce long transcripts, which means more model input per summary.
