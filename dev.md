# Bag-v2 development plan — 15 improvement phases

Created: 2026-12-29
Source: full-system audit (P0 security, P1 hardening, P2 product quality).
Goal: bring the whole system up to Claude Code / Codex / ChatGPT-grade quality and safety.

## Execution rules

- Phases run in order, 1 → 15. Each phase ends with verification before moving on.
- Preserve the existing UI/UX unless the phase explicitly changes it.
- Every phase adds or updates tests for its own behavior.
- Standard verification commands (run as relevant to the phase):
  - `npm run test:node`
  - `npm run test:python`
  - `npm run lint`
  - `npx tsc --noEmit`
  - `npm run build` (move `.next` aside first to avoid the sandbox bulk-delete guard)
- Status values: `pending`, `in progress`, `done`.

## Progress

| Phase | Tier | Title | Status |
| --- | --- | --- | --- |
| 1 | P0 | Lock down local Agent service (CORS / CSRF / body cap) | done |
| 2 | P0 | Protect BYOK API keys at rest, in the DOM and over the local bridge | done |
| 3 | P0 | Rate-limit and harden OTP verification | done |
| 4 | P0 | Shorten and make session cookies revocable | done |
| 5 | P1 | Stop trusting spoofable `X-Forwarded-For` | done |
| 6 | P1 | Authenticate, rate-limit and bound document endpoints | done |
| 7 | P1 | Block SSRF through user-controlled Ollama base URLs | done |
| 8 | P1 | Meter server-key endpoints (STT, TTS, free-chat) | done |
| 9 | P1 | Add test scripts, CI workflow and patch dependencies | done |
| 10 | P2 | Break up the UI monolith into hooks and components | done |
| 11 | P2 | Centralize local service URLs behind one config | done |
| 12 | P2 | Remove dead raw-log panel and fix stale ports/metadata | done |
| 13 | P2 | Harden Tauri desktop security config | done |
| 14 | P2 | Add optional Agent command approval gate and run limits | done |
| 15 | P2 | Close remaining reliability gaps (quota fail-closed, schema init caching, bounded progress, magic-byte checks) | done |

---

## Phase 1 — P0: Lock down local Agent service (CORS / CSRF / body cap)

**Problem:** `agent/agent_service.py` sends `Access-Control-Allow-Origin: *` and `do_POST` parses any body without checking `Origin` or `Content-Type`. Any website a user opens can POST to `127.0.0.1:8100/agent/run`, `/download`, `/files`, `/pick-folder` and run commands in their workspace.

**Work:**
- Replace wildcard CORS with an explicit origin allowlist (`http://127.0.0.1:3002`, `http://localhost:3002`, and origins configured via `BAGV2_ALLOWED_ORIGINS`), including the embedded Tauri origin.
- Reject `OPTIONS` and all requests whose `Origin` is not allowlisted (loopback browser requests without an `Origin` remain allowed for local tooling/tests, documented explicitly).
- Require `Content-Type: application/json` on all `POST` endpoints and cap `Content-Length` (e.g. 8 MB).
- Add an optional shared local token (`BAGV2_AGENT_TOKEN`) required for `/agent/run`, `/pick-folder`, `/download`, `/files`, `/agent/progress`, `/agent/resources`, supplied by the Next.js server and the desktop shell. Keep backwards compatibility for local tests when unset.
- Add `X-Content-Type-Options: nosniff` and `Cache-Control: no-store` to responses.

**Files:** `agent/agent_service.py`, `tests/test_agent_security.py`, `README.md` (if env var documented).

**Acceptance:** cross-origin POST rejected with 403; bad Content-Type rejected 415; oversized body rejected 413; token enforced when configured; all existing Python tests pass plus new ones.

## Phase 2 — P0: Protect BYOK API keys at rest, in the DOM and over the local bridge

**Problem:** `GET /api/settings` returns plaintext BYOK keys from Neon, `app/page.tsx` places them into DOM `defaultValue`, and the browser sends them to the local Python agent service.

**Work:**
- Add `lib/secret-box.ts`: AES-256-GCM seal/open using a key derived from `AUTH_SECRET` (with versioned prefix `enc:v1:`), transparently passing through legacy plaintext values on read.
- Encrypt on `updateUserSetting` for keys matching `/^apiKey/i`, decrypt on `getUserSettings` **server-side only** for backend routes.
- Add `getPublicUserSettings(userId)` that strips `apiKey*` and returns `hasApiKeyOpenRouter` / `hasApiKeyNvidia` / `hasApiKeyOpenAI` booleans + masked suffixes; use it in `GET /api/settings`.
- Change the Settings inputs in `app/page.tsx` to empty password fields with "saved" placeholder, only writing when the user types a new value; add a "Clear saved key" action.
- Stop sending BYOK keys from the browser to `/agent/run`: add a server-side short-lived local proxy endpoint (`POST /api/agent/key`) or have the local agent resolve keys through an authenticated `/api/agent/resolve-key` using the session cookie + local token, so plaintext keys never enter the browser → localhost request body.
- Add migration-safe handling so existing plaintext DB rows keep working after deploy.

**Files:** `lib/secret-box.ts` (new), `lib/persistence.ts`, `app/api/settings/route.ts`, `app/page.tsx`, `agent/agent_service.py`, `tests/secret-box.test.cjs` (new), `tests/test_agent_security.py`, `README.md`.

**Acceptance:** DB values for `apiKey*` start with `enc:v1:`; `/api/settings` never contains a key; UI never holds a key in an input value; Agent runs with BYOK still work; tests added.

## Phase 3 — P0: Rate-limit and harden OTP verification

**Problem:** `app/api/auth/verify-otp/route.ts` has no attempt limit; `hashOTP` uses unsalted SHA-256; `checkOtpRateLimit` and `checkPasswordRateLimit` delete all expired rows globally on every call.

**Work:**
- Add `attempts` and `locked_until` handling to `bag_otp` (migration via `ensureAuthTables` + `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` best-effort, or store attempts in `bag_otp_rate` keyed by email/IP to avoid schema change).
- Throttle `/api/auth/verify-otp` to e.g. 5 attempts per 10 minutes per email+IP and lock the OTP after 5 wrong guesses.
- Replace `hashOTP(otp)` with `HMAC-SHA256(AUTH_SECRET, email.toLowerCase() + ':' + otp)` (fallback deterministic local secret in dev), so a DB leak cannot be brute-forced offline.
- Remove global `DELETE FROM ... WHERE window_start < ...` sweeps from per-request paths; use targeted cleanup or periodic cleanup.
- Return `retryAfterSeconds` on 429.

**Files:** `lib/auth.ts`, `app/api/auth/verify-otp/route.ts`, `tests/auth-otp.test.cjs` (new).

**Acceptance:** 6 wrong OTPs lock the code; valid OTP still signs in; no global table sweep on auth paths; new tests pass.

## Phase 4 — P0: Shorten and make session cookies revocable

**Problem:** 10-year stateless JWT cookie with no server-side revocation; logout only clears the browser cookie.

**Work:**
- Reduce `maxAge` to 30 days in both `app/api/auth/password/route.ts` and `app/api/auth/verify-otp/route.ts`, and add a shared `setSessionCookie(response, token)` helper in `lib/auth.ts` so flags cannot drift.
- Add a `token_version` claim to session JWTs and a `bag_session_version` table keyed by user_id (or a `bag_revoked_sessions` table of `jti` values); verify in `getSessionUserFromRequest` and bump on logout / token rotation / password change.
- Ensure `secure` cookie flag is set for production HTTPS, with explicit local-loopback handling.
- Add `Cache-Control: no-store` on auth endpoints.

**Files:** `lib/auth.ts`, `app/api/auth/password/route.ts`, `app/api/auth/verify-otp/route.ts`, `app/api/auth/logout/route.ts`, `tests/auth-session.test.cjs` (new).

**Acceptance:** logout invalidates the JWT server-side; maxAge ≤ 30 days; cookie flags consistent; new tests pass.

## Phase 5 — P1: Stop trusting spoofable `X-Forwarded-For`

**Problem:** `clientIpFromRequest` (`lib/free-access.ts:302`) and `send-otp` take the first `x-forwarded-for` value, letting callers bypass guest quotas, guest-token issuance limits, and OTP send limits.

**Work:**
- Add `lib/client-ip.ts` with `clientIpFromRequest(request)`: only trust `x-forwarded-for` / `x-real-ip` when `TRUST_PROXY_HEADERS=true` (or when behind a known proxy CIDR); otherwise return `null` or the socket address from `request` when available.
- Add `TRUST_PROXY_HEADERS` to `.env.example` and README, defaulting to `false` for local/desktop and documented as `true` only behind a trusted reverse proxy (Vercel sets a trusted value).
- Use the shared helper in `app/api/auth/send-otp/route.ts`, `lib/auth.ts` callers, `lib/free-access.ts`, and all routes importing it.
- Ensure rate-limit keys degrade safely when IP is `null` (fall back to per-account key where possible).

**Files:** `lib/client-ip.ts` (new), `lib/free-access.ts`, `app/api/auth/send-otp/route.ts`, `.env.example`, `tests/client-ip.test.cjs` (new).

**Acceptance:** spoofed `X-Forwarded-For` cannot reset guest quotas when `TRUST_PROXY_HEADERS` is false; trusted-proxy mode still works; new tests pass.

## Phase 6 — P1: Authenticate, rate-limit and bound document endpoints

**Problem:** `/api/documents/analyze` and `/api/documents/generate` are unauthenticated and can spawn 180-second Node subprocesses repeatedly, with no output cap (zip bombs).

**Work:**
- Require a valid session or guest Bearer token on both routes.
- Add a per-user / per-IP daily request quota in `bag_free_usage` (e.g. 30 analyze + 30 generate per day) and enforce concurrency via a simple in-process semaphore plus a hard subprocess timeout lowered from 180 s to 60 s.
- Validate magic bytes for PDF (`%PDF-`), DOCX/XLSX/PPTX (`PK\x03\x04` + expected OOXML parts), and images in `lib/documents/engine.cjs`; reject mismatches.
- Cap extracted text length inside `analyzeFile` (e.g. 200k chars) and cap generated bytes (e.g. 25 MB) before returning.
- Add a zip-entry-count / uncompressed-size guard for OOXML archives.

**Files:** `app/api/documents/analyze/route.ts`, `app/api/documents/generate/route.ts`, `lib/documents/bridge.ts`, `lib/documents/engine.cjs`, `tests/test_agent_documents.py`, `tests/documents-api.test.cjs` (new).

**Acceptance:** unauthenticated POST returns 401; quota enforced; renamed executable rejected by magic bytes; all four formats still generate and analyze correctly.

## Phase 7 — P1: Block SSRF through user-controlled Ollama base URLs

**Problem:** `/api/ollama/models?baseUrl=` and `settings.ollamaBaseUrl` are fetched server-side without host validation.

**Work:**
- Add `lib/url-guard.ts`: `assertAllowedOllamaBaseUrl(url)` allowing only loopback (`127.0.0.1`, `localhost`, `::1`, `127.*`) by default, optional `OLLAMA_ALLOWED_HOSTS` env for LAN hosts, blocking credentials, non-HTTP(S), and redirect chains to disallowed hosts (`redirect: 'manual'`).
- Apply in `app/api/ollama/models/route.ts`, `app/api/chat/route.ts`, and `agent/agent_service.py` (`call_model`, `_ollama_models_list`, `/agent/run` `baseUrl`).
- Reject invalid URLs with 400 and a clear message; keep the default `http://127.0.0.1:11434` working.

**Files:** `lib/url-guard.ts` (new), `app/api/ollama/models/route.ts`, `app/api/chat/route.ts`, `agent/agent_service.py`, `tests/url-guard.test.cjs` (new), `tests/test_agent_security.py`.

**Acceptance:** `baseUrl=http://169.254.169.254` and `http://evil.example` rejected; local Ollama still works; new tests pass.

## Phase 8 — P1: Meter server-key endpoints (STT, TTS, free-chat)

**Problem:** `/api/stt`, `/api/tts`, and `/api/free-chat` spend server-owned provider keys without payload budgets or quotas on STT/TTS.

**Work:**
- Add `consumeServiceQuota(scope, key, limit)` on `bag_free_usage` for STT and TTS (separate buckets per user/guest IP, e.g. 20 requests/day).
- Enforce request size caps: STT already 25 MB, add TTS text length cap (e.g. 5,000 chars) and `/api/free-chat` body size cap (e.g. 2 MB, max 200 messages).
- Return 429 with `retryAfterSeconds` when exceeded.
- Keep BYOK and signed-in behavior intact where applicable.

**Files:** `app/api/stt/route.ts`, `app/api/tts/route.ts`, `app/api/free-chat/route.ts`, `lib/free-access.ts`, `tests/service-quota.test.cjs` (new).

**Acceptance:** repeated STT/TTS calls hit 429; oversized payloads hit 413; normal voice/chat unaffected.

## Phase 9 — P1: Add test scripts, CI workflow and patch dependencies

**Problem:** 45 tests exist with no runner script and no CI; `npm audit` reports 23 vulnerabilities (2 critical, 12 high).

**Work:**
- Add `package.json` scripts: `test:node` (`node --test tests/*.test.cjs`), `test:python` (`python -m unittest discover -s tests -p 'test_*.py'`), `test` (both).
- Add `.github/workflows/ci.yml` running `npm ci`, `npm run lint`, `npx tsc --noEmit`, `npm test`, `npm run build`, and Python tests.
- Run `npm audit fix` for non-breaking updates; evaluate breaking upgrades for `exceljs` (Zip Slip fix), `nodemailer`, `next`, `dompurify`, `pptxgenjs`/`image-size`, and `cross-spawn`; verify the document engine and build after changes.
- Document test commands in `README.md`.

**Files:** `package.json`, `.github/workflows/ci.yml` (new), `package-lock.json`, `README.md`, any code adjusted for upgraded deps.

**Acceptance:** `npm test` passes fully; CI file valid; critical/high audit findings resolved or explicitly documented with mitigation.

## Phase 10 — P2: Break up the UI monolith into hooks and components

**Problem:** `app/page.tsx` is ~4,052 lines with 83 `useState` hooks and 23 effects; `app/globals.css` is ~3,419 lines.

**Work (behavior-preserving refactor):**
- Extract `hooks/use-session.ts`, `hooks/use-chat.ts`, `hooks/use-agent-run.ts`, `hooks/use-ollama-models.ts`, `hooks/use-free-usage.ts`.
- Extract `components/composer-dock.tsx`, `components/settings-dialog.tsx`, `components/workspace-panel.tsx`, `components/auth-panel.tsx`, `components/threads-sidebar.tsx`.
- Split `app/globals.css` into `app/globals.css` + `app/styles/{base,chat,agent,settings,responsive}.css` imported from `globals.css`.
- Keep the exact DOM structure and class names so visual layout and existing tests stay unchanged.

**Files:** `app/page.tsx`, `app/globals.css`, `app/styles/*` (new), `hooks/*` (new), `components/*` (new).

**Acceptance:** `app/page.tsx` under ~600 lines; `npx tsc --noEmit`, lint, build and visual smoke check clean; no UI regression.

## Phase 11 — P2: Centralize local service URLs behind one config

**Problem:** `http://127.0.0.1:8100` is hardcoded ~8 times in `app/page.tsx`; `BAGV2_PROXY_URL` defaults to `:3002` in `agent/agent_service.py`.

**Work:**
- Add `lib/local-services.ts` exporting `agentServiceUrl(path)`, `webServiceUrl(path)`, `ollamaBaseUrl()`, with `NEXT_PUBLIC_AGENT_SERVICE_URL` / `BAGV2_PROXY_URL` / `OLLAMA_BASE_URL` overrides.
- Replace every hardcoded localhost URL in `app/page.tsx`, `app/api/agent/runs/route.ts` (if any), and `agent/agent_service.py` with the central config.
- Align desktop shell ports (`main.rs`) and `tauri.conf.json` capability remote URLs with the same defaults.

**Files:** `lib/local-services.ts` (new), `app/page.tsx`, `agent/agent_service.py`, `desktop/tauri/src/main.rs`, `desktop/tauri/capabilities/default.json`, `tests/local-services.test.cjs` (new).

**Acceptance:** no hardcoded `:8100` / `:3002` in UI source; overriding via env changes all callers; tests pass.

## Phase 12 — P2: Remove dead raw-log panel and fix stale ports/metadata

**Problem:** `agentLog` state is never written, so "Tool call details" always shows `—`; several comments/configs still say 8001/3000; `app/layout.tsx` metadata says "Vercel-ready upgrade of Bag-v2".

**Work:**
- Replace the dead `<pre className="raw-log">{agentLog || '—'}</pre>` with structured step details from `liveAgentLog` / the selected `AgentRunCard`, or remove the panel if redundant.
- Fix stale port references in `agent/agent_service.py:3`, `tauri.conf.json` `longDescription`, `deployment/windows/install-services.ps1` header comment, and any other docs.
- Update `app/layout.tsx` metadata title/description to Bag-v2's actual product description.

**Files:** `app/page.tsx`, `agent/agent_service.py`, `desktop/tauri/tauri.conf.json`, `deployment/windows/install-services.ps1`, `app/layout.tsx`, `app/globals.css` (unused `.raw-log` cleanup).

**Acceptance:** inspector shows real tool details; no stale 8001/3000 references; metadata accurate.

## Phase 13 — P2: Harden Tauri desktop security config

**Problem:** `tauri.conf.json` uses `"csp": null` and `withGlobalTauri: true` while loading a remote `http://127.0.0.1:3002` page.

**Work:**
- Set `app.security.csp` to a strict policy permitting the local web app's scripts/styles/connect/fonts/images (`default-src 'self'; connect-src 'self' http://127.0.0.1:* http://localhost:* https: wss:; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: http://127.0.0.1:*; ...`) and verify Next.js hydration still works.
- Set `withGlobalTauri: false`; expose only the explicit `invoke` methods needed (`pick_workspace_folder`, `restart_services`).
- Align `capabilities/default.json` `remote.urls` and `app.security.remoteDomains` with the actual local web origin; keep `core:default` minimal.
- Rebuild the desktop binary and smoke-test via Explorer.

**Files:** `desktop/tauri/tauri.conf.json`, `desktop/tauri/capabilities/default.json`, `packaging/Bag-v2.iss`.

**Acceptance:** desktop app loads Bag-v2 UI with CSP active; `window.__TAURI__` unavailable to remote page; folder picker and restart still work.

## Phase 14 — P2: Add optional Agent command approval gate and run limits

**Problem:** Regex command policy can be bypassed via interpreters (`python -c`, `node -e`, script-then-run). For Claude Code / Codex parity, high-risk actions should require explicit user approval.

**Work:**
- Add `POST /agent/approve` + `GET /agent/approval?runId=...` in `agent/agent_service.py`; when `requireApproval=true` (default for build mode, configurable), `exec_tool` pauses before `run_command` (and optionally `delete_file` outside own outputs) and waits for an approve/deny decision with a timeout (e.g. 120 s) and `set_stage("awaiting_approval")`.
- Show an approval card in the live task UI (`app/page.tsx` + `components/agent-run-card.tsx`) with the exact command, workspace, and Allow once / Deny buttons; wire polling into the existing progress loop.
- Add in-process run concurrency limit (e.g. 2 concurrent `/agent/run`) and per-run wall-clock cap (e.g. 30 min) with clean `RUN_PROGRESS` teardown.
- Keep `requireApproval=false` option for trusted local automation and preserve existing tests.

**Files:** `agent/agent_service.py`, `app/page.tsx`, `components/agent-run-card.tsx`, `tests/test_agent_security.py`, `tests/test_agent_approval.py` (new).

**Acceptance:** command waits for approval, deny blocks execution and logs it, approve executes, timeout denies; concurrency cap enforced; all tests pass.

## Phase 15 — P2: Close remaining reliability gaps

**Problem:** quota fails open without Neon; `ensureFreeTables()` / `ensureAuthTables()` execute on nearly every request; `RUN_PROGRESS` unbounded; document analysis validates only file extension.

**Work:**
- Make `consumeBucket` fail closed when `DATABASE_URL` is configured but Neon is unreachable (return false + 503/429 instead of silently allowing unlimited use); keep local-dev behavior explicit via env.
- Cache schema initialization success per process (`ensureFreeTables`, `ensureAuthTables`, `ensureExtendedTables`) with a negative retry backoff instead of running DDL on every call.
- Cap `RUN_PROGRESS` / `RUN_STATE` to active runs and add `MAX_ACTIVE_RUNS`; expire stale entries.
- Finish magic-byte / MIME validation started in Phase 6 across all analysis paths (including the Agent's `analyze_file`), and bound `RUN_PROGRESS` entry size.
- Add a final full regression pass: `npm test`, `npx tsc --noEmit`, `npm run lint`, `npm run build`, live web + agent health check, and README update summarizing all 15 phases.

**Files:** `lib/free-access.ts`, `lib/auth.ts`, `lib/persistence.ts`, `agent/agent_service.py`, `lib/documents/engine.cjs`, `tests/*`, `README.md`.

**Acceptance:** quota never silently fails open; schema init cached; progress map bounded; full suite green on live services.
