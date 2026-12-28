# Bag-v2 for Linux

The Linux build runs the same Bag-v2 web app + local agent service as the
Windows desktop app, launched from a desktop entry instead of the Tauri shell.

## Requirements

- Node.js >= 18 and npm
- Python 3
- curl and tar

On Debian/Ubuntu: `sudo apt install nodejs npm python3 curl tar`

## Install

```bash
tar -xzf Bag-v2-Linux-2.0.1.tar.gz
cd Bag-v2-Linux-2.0.1
./install-linux.sh
```

This downloads the Bag-v2 v2.0.1 source, installs dependencies, builds the
web app, and adds a **Bag-v2** entry to your applications menu.

## Configure

Before the first run, edit `~/.local/share/Bag-v2/.env` (created from
`.env.example`):

- `DATABASE_URL` — your Neon Postgres connection string
- `AUTH_SECRET` — a long random secret
- `APP_NAME=Bag-v2`
- Provider keys as needed: `OPENROUTER_API_KEY`, `NVIDIA_API_KEY`,
  `RESEND_API_KEY` (or SMTP settings for email codes)

## Run

Launch **Bag-v2** from your applications menu, or run:

```bash
~/.local/share/Bag-v2/run-linux.sh
```

The web app serves on http://127.0.0.1:3002 and the agent service on
http://127.0.0.1:8100; the browser opens automatically. Ctrl-C stops both.

To reinstall/update, run `./install-linux.sh` again — the previous install
is kept as a timestamped `.bak` folder next to it.
