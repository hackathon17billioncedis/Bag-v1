# Bag-v2

A Next.js + TypeScript AI assistant (Chat + local Agent mode), deployable on Vercel and installable as a Windows desktop app.

## Modes

- **💬 Chat** — cloud chat in the browser/desktop. Model picker (OpenRouter + NVIDIA NIM), streaming replies, voice (dictation + TTS), file attachments, web search, canvas editor with TXT/PDF/Word export, persistent history + auto-memory in Neon.
- **🤖 Agent** — local build mode. The header toggle switches Chat ↔ Agent. In Agent mode, tasks run through the local agent service (`agent/agent_service.py`, `127.0.0.1:8100`) with your agentic model + BYOK key: it can list/read/write files and run commands inside the workspace folder you provide, with a live tool log. Desktop/localhost only. The **Plan / Build** tabs next to the workspace picker switch between read-only investigation (`list_files`, `read_file`; proposes changes) and full edits/commands. **Browse…** opens the native folder picker. The desktop shell starts the agent service automatically if port 8100 is closed.
- **🦙 Ollama** — Settings → Ollama lets you set the Ollama base URL (default `http://127.0.0.1:11434`), add models by name, or fetch installed models (`/api/tags`). Added models appear under **Ollama** in Chat. Agent mode currently offers only its curated coding models with documented tool support. Install from https://ollama.com, then `ollama pull llama3.2`.

## Features

- Chat UI with model board (verified OpenRouter models — dead/rate-limited free models are pruned regularly; see `lib/models.ts`)
- Message feedback (thumbs up/down stored in Neon)
- Chat rename / duplicate / delete from the sidebar thread menu
- Memory management at `/memory` — view, edit, delete, add auto-derived notes
- Conversation export as JSON / Markdown / PDF (full thread, not just last reply)
- Settings dialog — theme, default model, web-search default, TTS model, **BYOK API keys** (OpenRouter / OpenAI / NVIDIA) + custom model ID, persisted per user in Neon
- Voice mode (STT via Whisper/Qwen ASR + on-device Whisper fallback, TTS via ElevenLabs/Fish Audio)
- Email OTP authentication — OTPs stored in Neon with per-email/IP rate limiting + resend cooldown; sent via SMTP (Gmail App Password) or Resend (`RESEND_API_KEY`)
- Admin dashboard at `/admin` (usage stats + user activity), gated by `ADMIN_EMAIL` allowlist or `is_admin` flag
- **Check for updates** (Settings) — compares against the latest GitHub release via the local agent

## Desktop app (Windows)

One folder, one repo:

```
Bag-v2/
├── app/ lib/ components/     web app (Vercel or local :3002)
├── agent/agent_service.py    local agent service (:8100)
├── desktop/tauri/            Tauri 2 shell (loads webapp on :3002)
├── deployment/windows/       NSSM service install/uninstall scripts
└── packaging/Bag-v2.iss      Inno Setup installer
```

- Build the shell: `cd desktop/tauri && cargo build --release` (Rust ≥1.77; deps pinned for current stable)
- Compile installer: `ISCC.exe packaging\Bag-v2.iss` → `Downloads\Bag-v2-Setup-2.0.0.exe`
- Install services (elevated): `deployment\windows\install-services.ps1 [-AppDir <Bag-v2 path>] [-AgentDir <agent path>]` — registers `BagV2.Web` (:3002) and `BagV2.Agent` (:8100) as auto-start Windows services via NSSM, with log rotation. Uninstall: `uninstall-services.ps1` (keeps `%ProgramData%\Bag-v2` data).
- Ports are chosen to avoid collisions: 3000 = other local apps, 3100 may be taken — Bag-v2 web uses **3002**, agent **8100**.
- Updates: publish a GitHub release `vX.Y.Z` with the Setup exe attached; users' **Check for updates** (Settings → via agent `/update/check`) then reports the new version + download link.

## Stack

- Next.js 15 App Router · React 19 · TypeScript
- OpenRouter API (chat) · NVIDIA NIM API (chat/image/TTS/video) · OpenAI (BYOK)
- Neon Postgres (`@neondatabase/serverless`) — threads, messages, memory, feedback, settings, OTPs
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
DATABASE_URL=postgresql://user:password@your-neon-host/neondb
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
- Database tables (`bag_otp`, `bag_feedback`, `bag_user_settings`, `deleted_at`, `is_admin`, …) are created/altered automatically on first use — no manual migration.
- Users can override provider keys per-account in **Settings → Your API keys (BYOK)**; those take precedence over the env keys above for that user's chats/agent runs.

## Run locally

Web only:

```bash
npm install
npm run build
npm start -- -p 3002   # http://localhost:3002
```

Desktop: build/install as above, or run `desktop\tauri\target\release\Bag-v2.exe` while the web (:3002) and agent (:8100) services are up.

## Build for Vercel

```bash
npm run build
```

Vercel detects Next.js automatically. Set the env vars above in the project settings (Production + Preview), then redeploy.

## Architecture notes

- `app/api/chat/route.ts` — streaming chat; routes per model to OpenRouter, OpenAI (BYOK), or NVIDIA NIM; persists turns to Neon.
- `app/api/auth/*` — OTP send/verify (Neon-backed, rate-limited), JWT session cookie (`bag-v1-session`, kept for session continuity).
- `app/api/feedback`, `app/api/memory`, `app/api/settings`, `app/api/export/[id]`, `app/api/conversations/[id]` — feedback, memory CRUD, per-user settings, thread export/rename/duplicate/delete.
- `lib/models.ts` — model board (chat + TTS), system prompt, model-id aliases. Free OpenRouter models are live-tested periodically; dead ones are removed.
- `lib/persistence.ts` — all Neon access (threads, messages, memory, feedback, settings, admin overview, schema bootstrap).
- `agent/agent_service.py` — local tool loop (`list_files`, `read_file`, `write_file`, `run_command`) against the user's provider/key/model; `GET /health`, `/version`, `/update/check`.

## Agent models and extensions

Chat and Agent keep separate model selections. Agent offers a curated list of coding models with documented function calling. Provider availability and account access can still vary. Local Ollama models are currently Chat-only until explicitly qualified for Agent use.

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

## Helper agents

In Agent mode, select a workspace and open **Agent instructions, skills & MCP tools**. Enable **Allow helper agents in Build** and optionally choose a different helper model. The lead can delegate when it needs help or when work can be split.

A delegation can run up to three helpers concurrently, with six helper tasks per run. Each helper gets its own conversation and may read workspace files and edit its explicitly assigned files. Helpers cannot run commands, call MCP tools or delegate further. The lead reviews the results and can run checks. Activity appears in the live tool log and is saved with the Agent conversation. Additional model calls may incur charges. Plan mode does not delegate.
