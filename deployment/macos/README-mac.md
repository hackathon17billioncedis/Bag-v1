# Bag-v2 for macOS — Coming Soon

A native macOS installer is in the works.

A macOS build cannot be produced from the Windows development machine used
for the Windows release: Tauri macOS binaries require a macOS build host
(Xcode/macOS SDK and linker), and the desktop shell's service-restart,
folder-picker, and path-discovery code is currently Windows-specific
(PowerShell / WinForms / Windows paths in `desktop/tauri/src/main.rs`).

Until the macOS build lands, Mac users can run Bag-v2 from source:

1. Install Node.js 20+, Python 3, and optionally Rust and Ollama.
2. `git clone https://github.com/hackathon17billioncedis/Bag-v1.git bag-v2 && cd bag-v2`
3. Copy `.env.example` to `.env.local` and set your keys (`DATABASE_URL`,
   `AUTH_SECRET`, provider keys, `APP_NAME=Bag-v2`).
4. Web app: `npm install && npm run build && npm start -- -p 3002`
   → http://127.0.0.1:3002
5. Agent service: `python3 agent/agent_service.py` (127.0.0.1:8100)
6. Optional desktop shell: `cd desktop/tauri && cargo build --release`

See the download page for details: https://jocular-sorbet-d40c07.netlify.app
