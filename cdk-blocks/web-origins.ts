/**
 * Origins the deployed web app is served from (Amplify Gen 3, see amplify.jsonc).
 *
 * The frontend and the API are on different origins, so these are allowed in two places:
 * the API's CORS list (`defaults.allowedOrigins` in index.cdk.ts) and the recordings
 * bucket's CORS rules (index.ts), which the browser uploads to with presigned URLs.
 * Plain origins only: scheme and host, no path, no trailing slash.
 */
export const WEB_ORIGINS: readonly string[] = ['https://talk-journal.amplify.app'];
