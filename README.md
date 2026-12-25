<p align="center">
  <a href="https://roxy.gg">
    <img src="roxy.png" alt="Roxy" width="640" />
  </a>
</p>

<p align="center">
  <strong>Languages:</strong>
  <a href="README.md">English</a> ·
  <a href="README.zh.md">简体中文</a> ·
  <a href="README.hi.md">हिन्दी</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.ar.md">العربية</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.pt.md">Português</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.ja.md">日本語</a>
  <br />
  <a href="#translations">Contribute in your language</a>
</p>

# Roxy

> An open-source AI coding agent for engineers — built as a cross-platform desktop app.

**Download:** [https://roxy.gg](https://roxy.gg)

Roxy is an [Electron](https://www.electronjs.org/) application written in **TypeScript** with a
**React** renderer. It ships a full agent **harness** in the main process: a provider-agnostic
tool-calling loop, per-model tuned system prompts, Plan/Build agents and subagents, disk-backed
context management, and integrations for MCP servers, language-server diagnostics, and `SKILL.md`
skills.

## Tech stack

| Layer        | Choice                             |
| ------------ | ---------------------------------- |
| Desktop      | Electron 33                        |
| Build tool   | electron-vite (Vite 5)             |
| UI           | React 18 + TypeScript              |
| Styling      | Tailwind CSS v4                    |
| Tool-calling | Vercel AI SDK (Anthropic + Google) |
| Integrations | Model Context Protocol SDK         |
| Storage      | better-sqlite3                     |
| Packaging    | electron-builder                   |
| Formatting   | Prettier                           |

## Project structure

```
roxy/
├── build/                  # Packaging resources (icons, entitlements)
├── resources/              # Static assets bundled with the app
│   └── prompts/            # Tuned per-model + agent system prompts (inlined at build via ?raw)
├── src/
│   ├── main/               # Electron main process (Node.js)
│   │   ├── index.ts        # App lifecycle, window creation, service startup
│   │   ├── harness/        # The agent loop: agent.ts (loop + tool schemas), tools.ts (dispatch)
│   │   ├── services/       # llm.ts, aisdk.ts, mcp.ts, lsp.ts, skills.ts, browser.ts, automation.ts, …
│   │   ├── db/             # better-sqlite3 store: schema, migrations, repo
│   │   └── ipc/            # ipcMain handlers wiring the renderer to the harness/services
│   ├── preload/            # Secure bridge between main and renderer (window.api)
│   ├── renderer/           # React app (Chromium): routes, components, store
│   └── shared/             # Pure, cross-process modules: tools, agents, prompt/prompt-text,
│                           #   providers, context, tool-history, mcp, lsp, skills, web, types
├── test/                   # smoke.ts (Electron) + shared.ts (pure Node) validation suites
├── electron.vite.config.ts # Main / preload / renderer build config
└── electron-builder.yml    # Distribution config
```

## Getting started

Native dependency builds require Python 3.11 (electron-builder's node-gyp 9
still uses `distutils`) and a platform C/C++ toolchain: Visual Studio C++ Build
Tools on Windows, Xcode Command Line Tools on macOS, or `build-essential` on
Debian/Ubuntu. If multiple Python versions are installed, set
`npm_config_python` to the Python 3.11 executable before installing.
On Debian/Ubuntu, also install the input-hook development libraries:

```bash
sudo apt-get install libx11-dev libxtst-dev libxrandr-dev libxt-dev
```

```bash
# Install dependencies
npm install

# Run in development (hot reload)
npm run dev
```

## MCP Tunnel

Open **Settings > Add-ons > MCP Tunnel** and click **Start Tunnel**. Add the copied URL as a
Streamable HTTP server in your MCP client. Select bearer authentication and use
**Copy token** for the secret. For clients with custom headers, use
`Authorization: Bearer <token>`. Never put it in the URL or a prompt. OAuth-only
connectors and legacy SSE clients are not supported.

Starting grants remote control. Tools for reading all projects and private bot chats include `project_list`,
`repo_search`, `repo_list`, `repo_status`, `session_list`, `bot_list`, `queue_list`
and `chat_read`. Chat text and queued prompts
may contain sensitive information. Only share with a trusted client. The relay
terminates TLS and processes requests and replies; this is not end-to-end encryption.

The same connection immediately enables `session_create`,
`session_rename`, `bot_create`, `chat_send`, `chat_queue`, `queue_manage` and
`chat_stop`. Treat this as granting
access to your machine: prompts run with the target agent's permissions and can
use paid services. Pass a session ID or a bot's `chatId` to `chat_send`, then poll
`chat_read` for progress. Sending resumes a paused queue. A timeout does not mean
a prompt failed; check before retrying.

For example, ask a connected client: "Start a session in Security UX to fix the
empty search state. Queue a follow-up to run the tests, then summarize the changes."

1. `repo_search` finds registered projects and direct repository children of
   multi-repo folders. `session_create` accepts a unique case-insensitive folder
   name or exact path, an optional title and an optional initial prompt. Ambiguous
   names require a path. A selected child becomes its own sidebar project.
2. Pass the returned `chatId` to `chat_queue` with `prompts` in order (1-10 per
   call). Work starts when idle. `notBefore` can delay a batch until a Unix
   timestamp in milliseconds. A delayed user prompt also holds later user prompts.
3. `queue_list` shows IDs, previews and wait reasons. `queue_manage` can `edit`
   or `cancel` a waiting user prompt by `queueId`, or `resume` a stopped queue.
   Unlike `chat_send`, `chat_queue` respects a pause. Each prompt is a separate
   turn, not conditional on success of the previous one. Use `chat_read` for replies.

There is no expiry. The desktop reconnects after network interruptions and relay
restarts. While Roxy is closed or asleep, requests cannot reach it. On a stable
relay with OS secure storage, reopening Roxy restores the same URL and token.
Temporary Cloudflare previews and devices without secure storage keep credentials
in memory only. Credentials are never restored to a different relay origin.
**Stop Tunnel** cancels retries, disconnects and deletes saved credentials. Already
accepted work can continue. Starting again issues a new URL and token.
No local port or separate tunnel program is needed. The default relay is
`https://roxy.gg`; set `ROXY_MCP_RELAY` to a trusted HTTPS origin (no path)
or a loopback development server to override MCP without rerouting phone sharing.

### Public preview before deployment

Install dependencies in both repositories (`ROXY_GG_DIR` defaults to `../roxy.gg`),
run `npm run build` in Roxy, and make `cloudflared` available on PATH or set
`CLOUDFLARED_BIN` to its executable. Quit other copies using the same Roxy profile
before launching the interactive preview.

- `npm run mcp:preview` starts an MCP-only loopback listener on port 3118, creates
  a temporary Cloudflare Quick Tunnel, waits for public DNS and launches the built
  desktop. Use **Settings > Add-ons > MCP Tunnel > Start Tunnel** to share. Stop revokes desktop
  access; quit the app to close the preview relay. Cloudflare terminates TLS.
  Quick Tunnels are for testing, not a stable production URL.
- `npm run smoke:mcp-tunnel` tests the full path on loopback by default. Set
  `ROXY_TEST_MCP_RELAY` to a trusted deployed HTTPS origin to test that relay.
- `npm run smoke:mcp-public` runs the same test through a fresh Cloudflare URL.
  `npm run smoke:mcp-public-ui` tests the built app's buttons over that public path.
  Both use temporary profiles, not the user's database. The agent test stubs the
  model response; no real model key or paid request is needed.

## Useful scripts

| Script                | Description                                   |
| --------------------- | --------------------------------------------- |
| `npm run dev`         | Start the app with hot reload                 |
| `npm run build`       | Type-check and build for production           |
| `npm run typecheck`   | Type-check main, preload, and renderer        |
| `npm run smoke`       | Run the shared (Node) + app (Electron) suites |
| `npm run format`      | Format the codebase with Prettier             |
| `npm run build:win`   | Build a Windows installer                     |
| `npm run build:mac`   | Build a macOS app                             |
| `npm run build:linux` | Build Linux packages (AppImage, deb)          |

## Architecture notes

- **Context isolation is enabled** and `nodeIntegration` is off. The renderer talks to the main
  process only through the typed `window.api` bridge defined in [`src/preload`](src/preload/index.ts).
- IPC handlers live in [`src/main/ipc`](src/main/ipc/index.ts). Add a new renderer-facing capability
  by registering an `ipcMain.handle(...)` there and exposing a matching method in the preload bridge.

### Agent harness

The main process runs a single provider-agnostic agent loop; the renderer only streams events.

- **Tool loop** — [`src/main/harness/agent.ts`](src/main/harness/agent.ts) owns the turn loop, the
  tool JSON-schemas (`BASE_SCHEMAS`), context trimming, and subagent dispatch.
  [`tools.ts`](src/main/harness/tools.ts) is the authoritative `runTool` dispatcher. The user-facing
  catalog in [`src/shared/tools.ts`](src/shared/tools.ts) mirrors it (the "Skills & Tools" page) and
  is guarded against drift by the shared smoke suite.
- **Providers** — the hand-rolled OpenAI/Copilot SSE path (with Copilot's short-lived-token refresh)
  lives in [`services/llm.ts`](src/main/services/llm.ts); Anthropic + Google route through the Vercel
  AI SDK in [`services/aisdk.ts`](src/main/services/aisdk.ts) so every family gets tool-calling.
- **Prompts & agents** — tuned per-model prompts are selected in
  [`src/shared/prompt.ts`](src/shared/prompt.ts) and inlined from `resources/prompts/*.txt` via `?raw`
  in [`prompt-text.ts`](src/shared/prompt-text.ts). Plan/Build agents + subagents are defined in
  [`src/shared/agents.ts`](src/shared/agents.ts); an agent's `tools` allowlist and `promptFile` are
  what make Plan genuinely read-only.
- **Context management** — overflow is measured against the model's real limit
  ([`src/shared/context.ts`](src/shared/context.ts)); large tool outputs spill to disk with a preview
  pointer ([`services/tool-output-store.ts`](src/main/services/tool-output-store.ts)); older turns are
  summarized by [`services/compaction.ts`](src/main/services/compaction.ts).
- **Ecosystem** — external tool servers via the MCP client
  ([`services/mcp.ts`](src/main/services/mcp.ts)), language-server diagnostics fed back after edits
  ([`services/lsp.ts`](src/main/services/lsp.ts)), and on-demand `SKILL.md` skills
  ([`services/skills.ts`](src/main/services/skills.ts)). Roxy's own differentiators — the persistent
  browser toolset ([`services/browser.ts`](src/main/services/browser.ts)) and persistent [bots](BOTS.md)
  ([`services/automation.ts`](src/main/services/automation.ts)) run through the same harness.

### Remote Workspace

Take a running session to your phone. **Remote Workspace** (bottom-left **CUSTOMIZE** group in the
sidebar) mints a room on roxy.gg, shows a QR + safe URL + PIN, and keeps the desktop as the
authoritative host while a phone drives it as a thin client — **your code and files never leave the
machine**; only the chat transcript and streamed agent events are relayed.

- **Host service** — [`main/services/remote.ts`](src/main/services/remote.ts) mints via
  `POST https://roxy.gg/api/remote/sessions`, holds the **host token**, and keeps a host WebSocket
  alive (auto-reconnect w/ backoff). On a guest `hello` it sends a transcript snapshot; on a guest
  `prompt` it persists the message and runs the turn, fanning every `LlmEvent` to the phone **and**
  the local renderer. **Stop sharing** revokes the room (host-token `DELETE`).
- **One loop, no drift** — both the local `llm:start` IPC path and a remote prompt call the shared
  [`main/services/session-turn.ts`](src/main/services/session-turn.ts) `runSessionTurn`, so a phone
  prompt behaves identically to a local one.
- **IPC** — `remote:start | remote:stop | remote:status` + a `remote:state` push
  ([`src/shared/ipc.ts`](src/shared/ipc.ts)), handlers in
  [`src/main/ipc`](src/main/ipc/index.ts), bridge in [`src/preload`](src/preload/index.ts), types in
  [`src/shared/api.ts`](src/shared/api.ts). The QR popup is
  [`renderer/src/components/RemoteWorkspaceDialog.tsx`](src/renderer/src/components/RemoteWorkspaceDialog.tsx)
  (offline QR via `qrcode.react` — nothing leaves the machine).
- **Security** — no login: a short-lived HMAC guest token rides in the URL fragment and the phone
  must also enter the **PIN** shown on the desktop. The room (and its tokens) is revoked on Stop, on
  too many wrong PINs, at the TTL, or shortly after the desktop disconnects. See the relay + protocol
  details in the [roxy.gg README](../roxy.gg/README.md#remote-workspace).

<a id="translations"></a>

## Translations

Roxy ships in English, 简体中文, हिन्दी, Español, العربية, Français, Português, Русский,
Deutsch, and 日本語. Native speakers can help make the interface clearer and more natural.
Issues and pull-request descriptions are welcome in any of these languages.

- English source strings live in
  [`src/renderer/src/locales/default.json`](src/renderer/src/locales/default.json).
- Translation catalogs live in
  [`src/renderer/src/locales`](src/renderer/src/locales).
- See the [localization guide](AGENTS.md#user-facing-strings-live-in-defaultjson) before editing
  UI copy or adding a language.
- Run `npm run i18n` to validate catalog structure, placeholders, and inline markup.

## License

[MIT](LICENSE) © Roxy.

Roxy is a fork of [opencode](https://github.com/sst/opencode) (also MIT) and
retains opencode's copyright alongside Roxy's own. See [LICENSE](LICENSE) and
[`resources/prompts/ATTRIBUTION.txt`](resources/prompts/ATTRIBUTION.txt) for
details.
