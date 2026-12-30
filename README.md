# Bag-v2

A Next.js + TypeScript AI assistant (Chat + local Agent mode), deployable on Vercel and installable as a Windows desktop app (Linux supported; macOS coming soon).

**Download for end users:** https://bag-v.netlify.app (Windows installer + Linux bundle, macOS soon). Current release: **v2.0.3**.

## Modes

- **💬 Chat** — cloud chat in the browser/desktop. Model picker (OpenRouter + NVIDIA NIM), streaming replies, voice (dictation + TTS), file attachments, web search, canvas editor with TXT/PDF/Word export, persistent history in Neon, auto-memory in local SQLite.
- **🤖 Agent** — local build mode, **locked until sign-in/sign-up**. The header toggle switches Chat ↔ Agent. In Agent mode, tasks run through the local agent service (`agent/agent_service.py`, `127.0.0.1:8100`) with your agentic model + BYOK key (or the Bag-v2 free token, see below): it can search, read, edit, write and delete workspace files, run commands and query local Ollama models, with a structured step timeline. Desktop/localhost only. The **Plan / Build** tabs next to the composer switch between read-only investigation (`list_files`, `find_files`, `read_file`, `search_files`, `ollama_models`; proposes changes) and full edits/commands. **Browse…** opens the native folder picker. The desktop shell starts the agent service automatically if port 8100 is closed.
- **🦙 Ollama** — Settings → Ollama lets you set the Ollama base URL (default `http://127.0.0.1:11434`), add models by name, or fetch installed models (`/api/tags`). Added models appear under **Ollama** in Chat. Models that Ollama reports as tool-capable (`capabilities` includes `tools`, via `/api/tags` or `/api/show`) are marked with an **Agent** badge in Settings and also appear in the **Agent** model picker (Plan + Build, with the same workspace/command security policy); chat-only models stay in Chat. Install from https://ollama.com, then `ollama pull llama3.2`.

## Access: accounts, guest preview & free models

- **Email-code or password sign-in/up** — both methods work for every account (Sign in / Sign up tabs × Email code / Password). Passwords are stored only as scrypt hashes in Neon (`bag_user_password`); password attempts are rate-limited per email/IP.
- **Free models without exposing the server key** — the real `OPENROUTER_API_KEY` stays server-side (Vercel env / local `.env`). On sign-in each user automatically gets a personal Bag-v2 token (`bag_live_…`, stored hashed in `bag_app_tokens`), which the Agent's `bagfree` provider and free chat use via the `/api/free-chat` proxy. Server-side enforcement: free-model allowlist + daily quota (default 100 requests/day, `FREE_USER_DAILY_LIMIT`). Paid models on the server key are rejected — they need the user's own BYOK key. Settings shows the masked token with a **Regenerate** button (old tokens are revoked immediately).
- **Your free-tier usage** — signed-in users and guests can see their own consumption: a compact pill in the top bar (`12/100 free today`, click to open Settings) and a meter in **Settings → Bag-v2 free access** showing used / limit, remaining requests and the reset time (UTC midnight for users, next hour for guests). Powered by `GET /api/free-usage` (signed-in session or guest Bearer token); usage is counted in the same `bag_free_usage` buckets that enforce the quota for both chat and agent free-model calls.
- **Guest preview** — logged-out visitors can click **Continue as guest** to mint a temporary 24h token limited to **Llama 3.1 8B only** (20 requests/hour per IP, `GUEST_HOURLY_LIMIT`). Agent mode stays locked for guests.
- **Kill switches** — set `FREE_MODELS_ENABLED=false` and/or `GUEST_ENABLED=false` to disable free access / guest preview without a code change. Admins can also revoke individual tokens at `/admin`.

## Memories in SQLite

Saved memories (auto-derived notes + anything added/edited on `/memory`, and the context injected into chats/agent runs) are stored in a **local SQLite database** via Node's built-in `node:sqlite` — no native dependency, no extra package. Accounts, sessions, threads, messages, settings, feedback, app tokens and quotas stay in **Neon Postgres** as before.

- Default file: `./data/memories.sqlite` (relative to the server's working directory; `data/` is git-ignored). Override with `MEMORY_SQLITE_PATH`.
- Schema: `memories(id, user_id, text, created_at, source_chat_id)` + `memory_meta`. Per-user isolation is enforced on every query; notes are deduplicated case-insensitively and capped at 25 per user.
- Existing memories from the old Neon `bag_memory` table are imported automatically the first time a user's memories are read (best-effort, once per user; Neon is left untouched).
- Requires Node ≥ 22.5 (for `node:sqlite`). On a serverless/read-only filesystem (e.g. Vercel), point `MEMORY_SQLITE_PATH` at a writable persistent volume or run the desktop/local deployment — otherwise the memory API returns "storage unavailable".

## Context window & auto-compaction

Like Claude Code / Codex, the app shows how much of the model's context window is in use and compacts automatically when it fills up:

- **Context meter** — shown above the composer in both Chat and Agent: `Context [bar] 8.4k / 128k · 7%` with a tooltip breaking down system prompt, memory, conversation and attachments. It turns amber at 70% and red at 90%. Chat counts are estimated from the outgoing prompt; Agent counts use the provider's measured `prompt_tokens + completion_tokens` from the latest model call when available (`lib/context-usage.ts` holds per-model window sizes, Ollama defaults to 8k).
- **Chat auto-compaction** — when the outgoing prompt reaches 80% of the window, `/api/chat` summarizes older turns into a compact summary (same model/key as the chat, 30s timeout, deterministic extractive fallback if that fails), keeps the recent tail verbatim, and continues the reply. The response carries `X-Bag-Compaction` (summary + counts); the client stores it per thread, shows a `compacted` badge and a notice (`Context compacted — N earlier messages summarized to free ~X tokens`), and sends `compactedSummary` + only the recent messages on following turns so it is not re-summarized every time. Full history remains in Neon for display/export.
- **Agent auto-compaction** — inside the tool loop (`agent/agent_service.py`), when the running context reaches 78% of the window, older steps (including tool calls/results) are summarized and replaced in the system prompt while recent steps stay verbatim. Tool-call/tool-result pairs are never split. A `context_compacted` entry appears in the tool log, and the run response returns `usage` (last `promptTokens`/`completionTokens`/`totalTokens`, `calls`, `totalPromptTokens`) and `compactions`, which are saved with the run so the meter and `compacted` badge survive reloads.

## Live Agent progress & history edit/revert

- **Live task visibility** — while an Agent task runs, the timeline shows a live card with the active prompt, current stage (`Starting…`, `Thinking about the next step…`, `Running command: …`, `Writing file: …`, `Compacting context…`, `Running helper agents…`), step number, elapsed timer and the most recent steps. The local service publishes per-run state at `GET /agent/progress?runId=…` (`RUN_STATE` + `RUN_PROGRESS` in `agent/agent_service.py`), and the client polls every 800 ms until the run finishes, then clears the state.
- **Structured task cards** (`components/agent-run-card.tsx`) — finished runs no longer dump raw tool-call rows. Each task shows a status pill (`Completed` / `Step limit` / `Stopped` / `Failed`), step count, total duration and token usage, followed by a compact vertical step timeline grouped by action (consecutive file writes collapse into `Updated N files` with expandable details). Click a step to inspect its command/result preview; long activity is truncated with **Show N more steps**.
- **Edit & resend / revert** — hover any older Chat message for **Edit & resend** (✎) and **Revert to here** (↺); hover any Agent run for **Edit & rerun** and **Revert to here**. Editing truncates the stored thread at that point (`PATCH /api/conversations/:id` with `keepMessages` or `keepRuns`, backed by `truncateConversation` / `truncateAgentRuns` in `lib/persistence.ts`) and submits the edited prompt as a fresh turn. Reverting keeps the chosen prefix and updates the thread metadata without re-running. Guest/local-only chats still revert in the browser; signed-in threads are persisted in Neon.

## Features

- Chat UI with model board (verified OpenRouter models — dead/rate-limited free models are pruned regularly; see `lib/models.ts`)
- Message feedback (thumbs up/down stored in Neon)
- Chat rename / duplicate / delete from the sidebar thread menu
- Memory management at `/memory` — view, edit, delete, add auto-derived notes (stored in local SQLite; see **Memories in SQLite** below)
- Conversation export as JSON / Markdown / PDF (full thread, not just last reply)
- Settings dialog — theme, default model, web-search default, TTS model, **BYOK API keys** (OpenRouter / OpenAI / NVIDIA) + custom model ID, persisted per user in Neon
- Voice mode (STT via Whisper/Qwen ASR + on-device Whisper fallback, TTS via ElevenLabs/Fish Audio)
- Email **OTP or password** authentication — OTPs stored in Neon with per-email/IP rate limiting + resend cooldown; sent via SMTP (Gmail App Password) or Resend (`RESEND_API_KEY`). Password sign-up/in available for all users (scrypt-hashed, rate-limited; see Access above)
- Admin dashboard at `/admin` (usage stats + user activity + free-token table with revoke), gated by `ADMIN_EMAIL` allowlist or `is_admin` flag
- **Check for updates** (Settings) — compares against the latest GitHub release via the local agent

## Desktop app (Windows)

One folder, one repo:

```
Bag-v2/
├── app/ lib/ components/     web app (Vercel or local :3002)
├── agent/agent_service.py    local agent service (:8100)
├── desktop/tauri/            Tauri 2 shell (loads webapp on :3002)
├── deployment/windows/       NSSM service install/uninstall scripts (Windows)
├── deployment/linux/         install-linux.sh + launcher + Bag-v2.desktop (Linux)
├── deployment/macos/         macOS status/notes (coming soon)
└── packaging/Bag-v2.iss      Inno Setup installer (Windows)
```

- Build the shell: `cd desktop/tauri && cargo build --release` (Rust ≥1.77; deps pinned for current stable)
- Compile installer: `ISCC.exe packaging\Bag-v2.iss` → `Downloads\Bag-v2-Setup-2.0.3.exe`
- Install services (elevated): `deployment\windows\install-services.ps1 [-AppDir <Bag-v2 path>] [-AgentDir <agent path>]` — registers `BagV2.Web` (:3002) and `BagV2.Agent` (:8100) as auto-start Windows services via NSSM, with log rotation. Uninstall: `uninstall-services.ps1` (keeps `%ProgramData%\Bag-v2` data).
- Ports are chosen to avoid collisions: 3000 = other local apps, 3100 may be taken — Bag-v2 web uses **3002**, agent **8100**.
- Updates: publish a GitHub release `vX.Y.Z` with the Setup exe attached; users' **Check for updates** (Settings → via agent `/update/check`) then reports the new version + download link.

## Linux

End users: download `Bag-v2-Linux-2.0.3.tar.gz` from the [download page](https://bag-v.netlify.app) (or the GitHub release), extract it, and run `./install-linux.sh`. Requires Node ≥18, npm, Python 3, curl, tar. It downloads the v2.0.3 source, builds the web app into `~/.local/share/Bag-v2`, creates `.env` from `.env.example` (fill in `DATABASE_URL`, `AUTH_SECRET`, `APP_NAME=Bag-v2`, provider keys), and installs a **Bag-v2** applications-menu launcher (`run-linux.sh` starts the agent on :8100 + web on :3002 and opens the browser). See `deployment/linux/README-linux.md`.

## macOS

**Coming soon** — a native macOS installer is in the works (it needs a Mac build host; see `deployment/macos/README-mac.md`). Until then, Mac users can run from source: Node 20+ and Python 3, `npm install && npm run build && npm start -- -p 3002`, plus `python3 agent/agent_service.py` for Agent mode.

## Stack

- Next.js 15 App Router · React 19 · TypeScript
- OpenRouter API (chat) · NVIDIA NIM API (chat/image/TTS/video) · OpenAI (BYOK)
- Neon Postgres (`@neondatabase/serverless`) — accounts, threads, messages, settings, feedback, OTPs, password hashes, app tokens, quotas
- SQLite (`node:sqlite`, local file) — saved memories only
- Python agent service (stdlib only) · Tauri 2 desktop shell · NSSM · Inno Setup

## Environment variables

Create `.env.local` (or set in Vercel → Settings → Environment Variables):

```env
OPENROUTER_API_KEY=your_openrouter_api_key_here
NVIDIA_API_KEY=nvapi-your_nvidia_api_key_here
NVIDIA_BASE_URL=https://integrate.api.nvidia.com/v1
OPENAI_API_KEY=sk-...                    # optional, only if the app-level fallback is wanted
RESEND_API_KEY=re-...                    # optional OTP sender (preferred over Gmail SMTP)
APP_NAME=Bag-v2
APP_URL=http://localhost:3000
SITE_URL=http://localhost:3000
OPENROUTER_DEFAULT_MODEL=meta-llama/llama-3.1-8b-instruct
OPENROUTER_MODELS=openrouter/free,recursive/flint-v1.1:free,liquid/lfm-3-1.7b:free,nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free,nvidia/nemotron-3.5-lightning:free,nvidia/nemotron-3.5-super-vl:free,meta-llama/llama-3.1-8b-instruct,mistralai/mistral-nemo,mistralai/mistral-small-24b-instruct-2501,mistralai/mistral-small-3.2-24b-instruct,qwen/qwen3-235b-a22b-2507
OPENROUTER_IMAGE_MODEL=black-forest-labs/flux.2-klein-4b
FREE_MODELS_ENABLED=true            # set false to disable token-based free access
GUEST_ENABLED=true                  # set false to disable guest preview tokens
FREE_USER_DAILY_LIMIT=100           # free requests/day per signed-in user (server key)
GUEST_HOURLY_LIMIT=20               # guest preview requests/hour per IP
DATABASE_URL=postgresql://user:password@your-neon-host/neondb
MEMORY_SQLITE_PATH=./data/memories.sqlite   # optional; local SQLite file for saved memories (default shown)
ADMIN_EMAIL=you@example.com
AUTH_SECRET=replace_with_a_long_random_secret
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=your_smtp_email@example.com
SMTP_PASSWORD=your_gmail_app_password
SMTP_FROM=Bag-v2 <no-reply@yourdomain.com>
NEXT_PUBLIC_API_BASE_URL=http://localhost:3000
```

Notes:

- OTP email preference: Resend (if `RESEND_API_KEY` set) → falls back to SMTP with retries. With Resend's onboarding sender, mail only reaches the Resend account owner's address until you verify your own sending domain; then set `SMTP_FROM` to that domain.
- Gmail SMTP needs 2-Step Verification + a Google **App Password** (spaces are stripped automatically).
- `AUTH_SECRET` signs the session cookie — required for sign-in to complete.
- Database tables (`bag_otp`, `bag_user_password`, `bag_app_tokens`, `bag_free_usage`, `bag_feedback`, `bag_user_settings`, `deleted_at`, `is_admin`, …) are created/altered automatically on first use — no manual migration.
- Users can override provider keys per-account in **Settings → Your API keys (BYOK)**; those take precedence over the env keys above for that user's chats/agent runs. BYOK usage is never quota-limited; the free daily quota applies only when a request falls back to the server key. Saved BYOK keys are AES-256-GCM encrypted in Neon using `AUTH_SECRET`, never returned to the browser, and passed to the local Agent service only as a 5-minute, single-use handle redeemed server-side via `/api/agent/resolve-key` (optionally guarded by `BAGV2_AGENT_TOKEN`).
- The server `OPENROUTER_API_KEY` is never sent to clients. Signed-in users receive a personal Bag-v2 token (hashed in Neon) and guests a temporary Llama-3.1-8B-only token; both are validated server-side together with model allowlists and quotas (see Access above).

## Run locally

Web only:

```bash
npm install
npm run build
npm start -- -p 3002   # http://localhost:3002
```

Desktop: build/install as above, or run `desktop\tauri\target\release\Bag-v2.exe` while the web (:3002) and agent (:8100) services are up.

Agent service only (for Agent mode / folder picker):

```bash
python3 agent/agent_service.py   # http://127.0.0.1:8100/health
```

Linux: see `deployment/linux/README-linux.md` (`install-linux.sh` builds everything and installs a desktop launcher).

## Build for Vercel

```bash
npm run build
```

Vercel detects Next.js automatically. Set the env vars above in the project settings (Production + Preview), then redeploy.

## Architecture notes

- `app/api/chat/route.ts` — streaming chat; routes per model to OpenRouter, OpenAI (BYOK), or NVIDIA NIM; persists turns to Neon. Server-key (free) requests are allowlist- and quota-checked; guests must present a preview token and are limited to Llama 3.1 8B.
- `app/api/free-chat/route.ts` — token-authenticated OpenAI-compatible proxy used by the local agent's `bagfree` provider; the real OpenRouter key stays server-side.
- `lib/free-access.ts` — Bag-v2 app/guest token issue+verify (hashed), model allowlists, and usage quotas (`bag_app_tokens`, `bag_free_usage`).
- `app/api/auth/*` — OTP send/verify + password sign-in/sign-up (Neon-backed, rate-limited), app-token issue/rotate (`app-token`), guest preview tokens (`guest-token`), JWT session cookie (`bag-v1-session`, kept for session continuity).
- `app/api/admin/free-tokens` — admin-only token list/revoke for the `/admin` dashboard.
- `app/api/feedback`, `app/api/memory`, `app/api/settings`, `app/api/export/[id]`, `app/api/conversations/[id]` — feedback, memory CRUD, per-user settings, thread export/rename/duplicate/delete.
- `lib/models.ts` — model board (chat + TTS), system prompt, model-id aliases. Free OpenRouter models are live-tested periodically; dead ones are removed.
- `lib/persistence.ts` — all Neon access (threads, messages, feedback, settings, admin overview, schema bootstrap); re-exports the memory helpers.
- `lib/memory-store.ts` — SQLite-backed memory store (`getUserMemory`, `appendMemoryNote`, `updateMemoryItem`, `deleteMemoryItem`) + one-time import of legacy Neon memories.
- `lib/context-usage.ts` — token estimation, per-model context windows, usage meter maths and compaction helpers (split/encode/decode/fallback summary).
- `app/api/free-usage/route.ts` — per-user / per-guest free-tier usage summary (used, limit, remaining, reset time).
- `agent/agent_service.py` — local tool loop (`list_files`, `find_files`, `read_file`, `search_files`, `write_file`, `edit_file`, `delete_file`, `run_command`, `ollama_models`) against the user's provider/key/model; workspace confinement + command policy (see **Agent Build security**); `GET /health`, `/version`, `/update/check`, `/agent/progress`.

## Agent models and extensions

Chat and Agent keep separate model selections. Agent offers a curated list of cloud coding models with documented function calling, plus local Ollama models that report tool-calling support. Provider availability and account access can still vary. Capabilities are fetched from Ollama when you sign in / change models, cached locally, and refreshed with **Fetch from Ollama**.

In Agent mode, open **Agent instructions, skills & MCP tools** after choosing a workspace.

- Enable **Use workspace AGENTS.md** to include the root workspace instructions.
- Select **Find workspace skills** to discover `SKILL.md` files in `.agents/skills/<name>`, `.codex/skills/<name>`, or `skills/<name>`. Select instructions to include in subsequent tasks. Skill scripts are not automatically executed.
- For Build, enable local MCP servers and paste a configuration such as the one below. The configuration lives in the current window and is not saved to the account. Each task starts the configured servers, discovers their tools, and closes them when the task finishes.

```json
{
  "mcpServers": {
    "example": {
      "command": "python",
      "args": ["C:/path/to/your/mcp_server.py"]
    }
  }
}
```

The current integration supports local stdio servers using the MCP initialization handshake. Remote HTTP servers, resource/prompt discovery and newer stateless-only servers are not supported. Plan mode does not start MCP servers and uses its built-in read-only tools.

## Agent Build security

Agent **Build** executes tools without asking for approval on every action (Plan mode is read-only). Because of that, the local agent service (`agent/agent_service.py`) enforces workspace isolation and a command policy on every tool call — the same idea as Codex/Claude Code style sandboxed workspaces:

- **Workspace confinement** — every file tool (`list_files`, `find_files`, `read_file`, `search_files`, `write_file`, `edit_file`, `delete_file`) and the `/files` listing endpoint only accept paths relative to the chosen workspace. Absolute paths, `..` traversal, `~`, drive/UNC paths and symlinks that resolve outside the workspace are rejected. Direct writes/deletes inside `.git/` are blocked, `delete_file` removes single regular files only, and file reads/writes are capped at 500 KB. `/agent/run` requires an existing workspace folder.
- **Command policy for `run_command`** — before a shell command runs it is checked for: privilege escalation (`sudo`, `runas`, `psexec`, `-Verb RunAs`), power/disk/boot commands (`shutdown`, `format`, `diskpart`, `bcdedit`), registry/service/account changes (`reg add`, `sc`, `net user`, `netsh`, `schtasks`, `wmic`, `takeown`), process termination (`taskkill`, `pkill`), download-and-execute / encoded payloads (`curl … | sh`, `Invoke-Expression`, `iex`, `-EncodedCommand`, `DownloadString`), reverse shells (`nc -e`, `/dev/tcp/`), credential theft (`.ssh`, `.aws`, `id_rsa`, `wallet.dat`, `lsass`, `/etc/shadow`, `%USERPROFILE%`, `$env:`), wildcard/root deletions (`rm -rf *`, `rm -rf /`, `del /s /q …`), and any argument referencing a path outside the workspace. Rejections are returned to the model and shown in the tool log as `blocked by workspace security policy: …`.
- **Scrubbed child environment** — commands and MCP stdio servers do not inherit API keys, tokens, passwords, `DATABASE_URL` or SMTP/Resend secrets (`OPENROUTER_API_KEY`, `AUTH_SECRET`, etc. are stripped).
- **Helper agents** — limited to reading/searching the workspace and writing only their explicitly assigned files; they cannot run commands, MCP tools or delegate.
- **Local HTTP boundary** — the agent service only allows CORS from the local Bag-v2 web origins (`http://127.0.0.1:3002`, `http://localhost:3002`, `http://127.0.0.1:3100`, and the Tauri origins), requires `Content-Type: application/json` with an 8 MB body cap, sends `X-Content-Type-Options: nosniff` + `Cache-Control: no-store`, and can require a shared secret via `BAGV2_AGENT_TOKEN` (sent as `X-Bagv2-Token`). Set `BAGV2_ALLOWED_ORIGINS` to add extra origins. A web page from another origin cannot drive the local agent.
- **Scope note** — this is layered, cross-platform defence in depth for a local desktop agent, not an OS-level container sandbox. Point the agent at project folders you are comfortable letting it edit and run commands in; MCP servers you configure are launched as local processes with the workspace as their working directory.

Tests: `tests/test_agent_security.py` covers path traversal, symlink escape, blocked/allowed command patterns, env scrubbing and the `/files` + `/agent/run` validation; `tests/test_agent_tools.py` covers the expanded tool schemas, search/find/edit/delete behavior, plan-mode restrictions and relative path summaries.

## Agent tools

Local Ollama models and cloud models share the same structured toolset (small local models benefit from targeted tools that require fewer output tokens):

| Tool | Mode | Purpose |
| --- | --- | --- |
| `list_files` | Plan + Build | List a workspace-relative directory |
| `find_files` | Plan + Build | Glob for files (`**/*.js`, `src/*.tsx`) |
| `read_file` | Plan + Build | Read a text file, optionally by `startLine`/`endLine` |
| `search_files` | Plan + Build | Regex/plain-text search with `path`, `glob` and line numbers |
| `analyze_file` | Plan + Build | Extract structured text from PDF, Word, Excel, PowerPoint, CSV or text files |
| `ollama_models` | Plan + Build | List installed local Ollama models and capabilities (localhost only) |
| `write_file` | Build | Create or overwrite a file |
| `edit_file` | Build | Exact find-and-replace in an existing file (must match once) |
| `delete_file` | Build | Delete a single workspace file |
| `create_document` | Build | Generate a formatted PDF, Word, PowerPoint or Excel file from a structured spec |
| `run_command` | Build | Run a screened shell command in the workspace |

Helpers additionally get `find_files`, `search_files`, `analyze_file`, `edit_file` and `delete_file` within their assigned files, and MCP servers can contribute tools in Build mode.

## Documents: generation & analysis

A shared document engine (`lib/documents/engine.cjs`, invoked by Next.js routes and by the local agent via `agent/doc_engine.cjs`) produces real, styled office files and parses uploaded ones:

- **Structured generation** — `create_document` (Agent) and `/api/documents/generate` (Chat/Canvas) accept a JSON spec with `title`, `subtitle`, `author`, `theme`, and format-specific `sections` (PDF/Word), `slides` (PowerPoint) or `sheets` (Excel). Markdown text is also parsed into headings, bullets, code blocks and tables automatically.
  - **PDF** — branded cover band, accent headings, bullets, styled tables, page numbers and footer (`jspdf` + `jspdf-autotable`).
  - **Word** — title/subtitle/heading styles, bullets, shaded table headers, page-number footer (`docx`).
  - **PowerPoint** — 16:9 master, cover slide, consistent theme, bullet/table slides, speaker notes and slide numbers (`pptxgenjs`).
  - **Excel** — named sheets, styled header row, auto-filter, frozen header, alternating rows, number formatting and formulas (`exceljs`).
- **Agent downloads** — generated files appear in the workspace file list with a download button backed by the workspace-confined `GET /download` endpoint on `127.0.0.1:8100`.
- **File analysis** — Chat attachments (PDF, DOCX, XLSX, PPTX, CSV, images, text/code) are parsed by `POST /api/documents/analyze` before being added to the prompt; the Agent can inspect any workspace file with `analyze_file` (15 MB cap). Extracted text is truncated to keep context bounded.
- **Canvas exports** — structured TXT, PDF, Word, PowerPoint and Excel exports of the current reply/canvas text. Asking Chat to "create a PDF / PowerPoint / Word / Excel…" also automatically generates a downloadable file from the reply.

## Helper agents

In Agent mode, select a workspace and open **Agent instructions, skills & MCP tools**. Enable **Allow helper agents in Build** and optionally choose a different helper model. The lead can delegate when it needs help or when work can be split.

A delegation can run up to three helpers concurrently, with six helper tasks per run. Each helper gets its own conversation and may read workspace files and edit its explicitly assigned files. Helpers cannot run commands, call MCP tools or delegate further. The lead reviews the results and can run checks. Activity appears in the live tool log and is saved with the Agent conversation. Additional model calls may incur charges. Plan mode does not delegate.


## Tests & CI

```bash
npm test            # node --test tests/*.test.cjs + python unittest discover
npm run test:node   # node tests only
npm run test:python # python tests only
npm run lint
npx tsc --noEmit
npm run build
```

CI (`.github/workflows/ci.yml`) runs lint, typecheck, both test suites and the production build on every push/PR.

`npm audit fix` (non-breaking) was applied; 9 findings remain (2 moderate, 7 high in transitive deps such as `exceljs`/`uuid`) that require breaking upgrades — tracked under Phase 9 of `dev.md`, not forced.

## Hardening phases 1–15 (see dev.md)

All 15 phases from the 2026-12-29 audit are implemented: local-agent lockdown, BYOK key encryption, OTP/session hardening, proxy-IP handling, document endpoint auth/quotas/magic-byte checks, Ollama SSRF guard, STT/TTS/free-chat metering, test scripts + CI, CSS split into `app/styles/*` + `hooks/use-free-usage.ts` extraction, central `lib/local-services.ts` URLs, structured tool-call details, strict Tauri CSP (`withGlobalTauri: false`), optional Agent command approval gate (`requireApproval`, `/agent/approve`) with run concurrency/time limits, and reliability fixes (fail-closed quotas, cached schema init, bounded run-progress maps).
