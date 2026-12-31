# DeepChat multi-platform client

A Vue 3 + Vite rewrite of [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo), sharing the chat UI and business logic across static Web and uTools.

[中文使用说明](README.zh-CN.md)

Requires Node.js 24 and pnpm 11.

~~~sh
pnpm install --frozen-lockfile
pnpm build
~~~

- Web: deploy `build/web/` to a static HTTP(S) server. No application backend is required. Use `pnpm build:web` for this target only.
- uTools: import `dist/plugin.json` in Developer Tools and open the `DeepChat` command. Use `pnpm build:utools` for this target only. Live development uses the source-root `plugin.json` and `pnpm dev` on port 8090.

`pnpm build` builds Web only, making it the standard build command for hosting platforms. Use `pnpm build:all` for both distributions.

When the Web build is served over HTTPS, install DeepChat from the Chrome or Edge menu. In Safari on iPhone or iPad, use Share → Add to Home Screen and enable Open as Web App when offered. After the first successful online load, the app can open offline and display conversations saved in the current browser. Generating replies and syncing with WebDAV require a connection. Once a new version is ready, close all DeepChat windows and tabs on the same site and reopen to apply the update.

## Cloudflare Workers with GitHub

The root `wrangler.jsonc` publishes `build/web` as static assets. No Worker handler, deployment shell script or GitHub Actions deployment job is required.

Connect your GitHub repository to a Cloudflare **Worker**, use the repository root, select production branch `main`, and set:

| Setting | Value |
| --- | --- |
| Worker name | `deepchat`, matching `wrangler.jsonc` |
| Build command | `pnpm run build` |
| Deploy command | `pnpm run deploy`, or the default `npx wrangler deploy` |

Cloudflare reads `.node-version` and the `packageManager` field to select Node.js and pnpm. Production-branch pushes then trigger its build and deployment. The build command is configured in Workers Builds; this project does not also set Wrangler `build.command`, which would cause duplicate builds. See [Workers Builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/) and [build image version selection](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/).

API keys and WebDAV credentials remain user-configured inside the application. WebDAV must allow the deployed origin through CORS. After `pnpm build`, use `pnpm exec wrangler deploy --dry-run` for a local deployment validation; `pnpm run deploy` performs a real, authenticated deployment.

Chats are saved locally first: IndexedDB on Web and uTools. WebDAV replaces uTools cloud sync. Existing local uTools chats/preferences are read once into the new repository; the old database is retained.

Configure an existing, preferably dedicated WebDAV directory on each device. Test the connection before enabling sync. The server must support GET/PUT/DELETE, strong ETags, If-Match and If-None-Match. The static Web version connects directly and requires CORS for its origin, the relevant request headers and an exposed ETag header; HTTPS pages need HTTPS services. There is no relay service. uTools uses a native network adapter.

File GET responses must include a strong ETag and `Access-Control-Expose-Headers: ETag`. Adding the expose header only to OPTIONS responses is insufficient. If uTools works while Web reports an unreadable ETag, check this response configuration and whether a proxy is returning weak (`W/`) ETags.

The sync index commits after immutable session content. Concurrent edits retain conflict copies, deletion tombstones prevent stale offline clients from restoring deleted chats, and obsolete content is collected after index commits. API keys and WebDAV credentials remain device-local, without additional application-level encryption.

Sync is triggered by startup, foreground entry, network restoration, local synchronized changes or manual action; successful sync does not start periodic polling. Local changes debounce for 1.5 seconds; foreground events use a 60-second cooldown after success unless changes are pending. Concurrent triggers share one task and coalesce new changes into a follow-up round. Device-local settings and unchanged saves do not schedule sync. Failures retry after 30 seconds, 1, 2, 4, 8 and then 10 minutes, capped at 10 minutes; automatic triggers respect backoff, manual sync bypasses it, and success resets it. Remote edits appear on the next event-triggered sync.

Attachment binaries never enter WebDAV. Only metadata, device/path references and DeepSeek file IDs are synchronized. uTools keeps user-owned files in place and manages clipboard copies locally. Web stores local Blobs. Managed copies are removed after the last chat/branch reference disappears; user originals remain intact. Chat and upload requests send relevant content to DeepSeek. Voice input and read-aloud have been removed; no ASR/TTS endpoints are called. There is no history import/export.
## Checks

~~~sh
pnpm type
pnpm lint
pnpm test
pnpm build:all
node --test test/browser.cjs
~~~

Browser regression tests require a Web build and Chrome, Edge or Playwright Chromium. Set `BROWSER_PATH` if needed. They use mocked WebDAV and DeepSeek responses, check native text selection and the absence of voice controls or speech requests, and close their temporary browser and HTTP servers on completion.

The local migration snapshots in `legacy/react/` and `test/legacy/` are excluded from version control, builds and tests.

MIT. Include LICENSE when distributing.
