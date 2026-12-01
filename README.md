# DeepChat multi-platform client

A Vue 3 / uni-app rewrite of [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo), sharing the chat UI and business logic across static Web, uTools, and Android App resource builds.

[中文使用说明](README.zh-CN.md)

Requires Node.js 24 and pnpm 11.

~~~sh
pnpm install --frozen-lockfile
pnpm build
~~~

- Web: deploy `build/web/` to a static HTTP(S) server. No application backend is required. Use `pnpm build:web` for this target only.
- uTools: import `dist/plugin.json` in Developer Tools and open the `DeepChat` command. Use `pnpm build:utools` for this target only. Live development uses the source-root `plugin.json` and `pnpm dev` on port 8090.
- Android: `pnpm build:android` emits uni-app resources in `build/android/`, not an APK. Configure a real DCloud AppID, Android package name and signing in HBuilderX before packaging. The AppID in `src/manifest.json` is a placeholder. iOS and mini programs are not included.

`pnpm build` builds Web only, making it the standard build command for hosting platforms. Use `pnpm build:all` for all three distributions.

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

Chats are saved locally first: IndexedDB on Web/uTools and uni-app local storage on Android. WebDAV replaces uTools cloud sync. Existing local uTools chats/preferences are read once into the new repository; the old database is retained.

Configure an existing, preferably dedicated WebDAV directory on each device. Test the connection before enabling sync. The server must support GET/PUT/DELETE, strong ETags, If-Match and If-None-Match. The static Web version connects directly and requires CORS for its origin, the relevant request headers and an exposed ETag header; HTTPS pages need HTTPS services. There is no relay service. uTools and Android use native network adapters.

The sync index commits after immutable session content. Concurrent edits retain conflict copies, deletion tombstones prevent stale offline clients from restoring deleted chats, and obsolete content is collected after index commits. API keys and WebDAV credentials remain device-local, without additional application-level encryption.

Attachment binaries never enter WebDAV. Only metadata, device/path references and DeepSeek file IDs are synchronized. uTools keeps user-owned files in place and manages clipboard copies locally. Web stores local Blobs; Android keeps private copies and source path/URI references. Managed copies are removed after the last chat/branch reference disappears; user originals remain intact. Chat, upload and speech requests still send relevant content to DeepSeek. There is no history import/export.

Validation: `pnpm type`, `pnpm lint`, `pnpm test`, `pnpm build:all`, then `node --test test/browser.cjs`. Browser tests use local mock services and a simulated microphone, require Chrome/Edge/Playwright Chromium (optionally BROWSER_PATH), and close temporary services and the browser on completion. Actual Android permissions, file selection, recording and service compatibility require device testing.

The local migration snapshots in `legacy/react/` and `test/legacy/` are excluded from version control, builds and tests.

MIT. Include LICENSE when distributing.
