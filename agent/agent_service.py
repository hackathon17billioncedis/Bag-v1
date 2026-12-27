#!/usr/bin/env python3
"""Bag-v1 Agent Service (local, BYOK).
Listens on http://127.0.0.1:8001. The user enables Agent Mode in the UI
(that is the authorization), then this service runs a tool loop against
the user's OWN provider key (OpenRouter / OpenAI / NVIDIA) inside the
chosen workspace. No per-action approval prompts.
Tools: list_files, read_file, write_file, run_command.
"""
import json, os, subprocess, urllib.request, urllib.error
from http.server import HTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

PORT = 8100
MAX_ITERS = 50

# Load Bag-v1/.env so server keys work when no BYOK key is provided.
def _load_env():
    here = os.path.dirname(os.path.abspath(__file__))
    for cand in [os.path.join(here, "..", ".env"), os.path.join(os.getcwd(), ".env")]:
        if os.path.exists(cand):
            for line in open(cand, encoding="utf-8"):
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.strip())
            break
_load_env()
VERSION = "1.0.0"
UPDATE_REPO = "hackathon17billioncedis/Bag-v1"
UPDATE_URL = f"https://api.github.com/repos/{UPDATE_REPO}/releases/latest"

PROVIDERS = {
    "openrouter": "https://openrouter.ai/api/v1/chat/completions",
    "openai": "https://api.openai.com/v1/chat/completions",
    "nvidia": "https://integrate.api.nvidia.com/v1/chat/completions",
    "ollama": "http://127.0.0.1:11434/v1/chat/completions",
}

TOOLS = [
    {"type":"function","function":{"name":"list_files","description":"List files under a workspace-relative dir","parameters":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}}},
    {"type":"function","function":{"name":"read_file","description":"Read a workspace-relative text file","parameters":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}}},
    {"type":"function","function":{"name":"write_file","description":"Create or overwrite a workspace-relative file","parameters":{"type":"object","properties":{"path":{"type":"string"},"content":{"type":"string"}},"required":["path","content"]}}},
    {"type":"function","function":{"name":"run_command","description":"Run a shell command in the workspace","parameters":{"type":"object","properties":{"command":{"type":"string"}},"required":["command"]}}},
]

def exec_tool(name, args, workspace, mode="build"):
    if mode == "plan" and name in ("write_file", "run_command"):
        return "plan mode: write_file and run_command are disabled; propose the change instead"
    try:
        if name == "list_files":
            target = os.path.join(workspace, args.get("path", "."))
            return "\n".join(sorted(os.listdir(target))[:200])
        if name == "read_file":
            with open(os.path.join(workspace, args["path"]), encoding="utf-8", errors="replace") as f:
                return f.read(20000)
        if name == "write_file":
            dest = os.path.join(workspace, args["path"])
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            with open(dest, "w", encoding="utf-8") as f:
                f.write(args.get("content", ""))
            return f"wrote {args['path']} ({len(args.get('content',''))} bytes)"
        if name == "run_command":
            p = subprocess.run(args["command"], shell=True, cwd=workspace,
                               capture_output=True, text=True, timeout=600)
            return f"exit={p.returncode}\n--- stdout ---\n{p.stdout[-8000:]}\n--- stderr ---\n{p.stderr[-4000:]}"
    except Exception as e:
        return f"tool error: {e}"
    return "unknown tool"

def call_model(provider, key, model, messages, base_url=None, tool_list=None):
    body = json.dumps({"model": model, "messages": messages, "tools": tool_list if tool_list is not None else TOOLS, "temperature": 0.2}).encode()
    if provider == "ollama":
        url = (base_url or "http://127.0.0.1:11434").rstrip("/") + "/v1/chat/completions"
        headers = {"Content-Type": "application/json"}
    else:
        url = PROVIDERS[provider]
        headers = {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}
    req = urllib.request.Request(url, data=body, headers=headers)
    with urllib.request.urlopen(req, timeout=300) as r:
        return json.load(r)

PLAN_TOOLS = [t for t in TOOLS if t["function"]["name"] in ("list_files", "read_file")]

def pick_folder(initial_dir=""):
    # Run the WinForms picker in its own STA PowerShell process. tkinter needs the
    # main thread and can render behind the Tauri window; a child dialog is topmost.
    initial = (initial_dir or os.path.expanduser("~")).replace("'", "''")
    script = (
        "Add-Type -AssemblyName System.Windows.Forms;"
        "$d = New-Object System.Windows.Forms.FolderBrowserDialog;"
        "$d.Description = 'Choose the workspace folder for Agent mode';"
        "$d.ShowNewFolderButton = $true;"
        f"if (Test-Path -LiteralPath '{initial}') {{ $d.SelectedPath = '{initial}' }};"
        "$f = New-Object System.Windows.Forms.Form;"
        "$f.TopMost = $true; $f.ShowInTaskbar = $false; $f.Opacity = 0;"
        "$f.StartPosition = 'Manual'; $f.Location = New-Object System.Drawing.Point(-2000,-2000);"
        "$f.Show(); $f.Activate();"
        "if ($d.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) };"
        "$f.Close()"
    )
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    p = subprocess.run(
        ["powershell", "-NoProfile", "-STA", "-Command", script],
        capture_output=True, text=True, timeout=600, creationflags=creationflags,
    )
    return p.stdout.strip()

class Handler(BaseHTTPRequestHandler):
    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def _json(self, obj, code=200):
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self._cors()
        self.end_headers()
        self.wfile.write(json.dumps(obj).encode())

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/files":
            qs = parse_qs(parsed.query)
            workspace = (qs.get("workspace") or [""])[0]
            sub = (qs.get("path") or ["."])[0]
            try:
                target = os.path.join(workspace, sub) if workspace else sub
                entries = []
                for name in sorted(os.listdir(target))[:300]:
                    full = os.path.join(target, name)
                    entries.append({"name": name, "type": "dir" if os.path.isdir(full) else "file",
                                    "size": os.path.getsize(full) if os.path.isfile(full) else None})
                return self._json({"workspace": workspace, "path": sub, "entries": entries})
            except Exception as e:
                return self._json({"error": str(e)}, 400)
        if self.path == "/health":
            self._json({"status": "ok", "port": PORT, "version": VERSION})
        elif self.path == "/version":
            self._json({"version": VERSION})
        elif self.path == "/update/check":
            try:
                req = urllib.request.Request(UPDATE_URL, headers={"Accept": "application/vnd.github+json", "User-Agent": "Bag-v1-Updater"})
                with urllib.request.urlopen(req, timeout=20) as r:
                    release = json.load(r)
                latest = str(release.get("tag_name", "")).lstrip("v")
                def parts(v):
                    return [int(x) for x in v.split(".") if x.isdigit()]
                newer = parts(latest) > parts(VERSION) if latest else False
                assets = [{"name": a.get("name"), "url": a.get("browser_download_url")} for a in release.get("assets", [])]
                self._json({"current": VERSION, "latest": latest, "updateAvailable": newer,
                            "url": release.get("html_url"), "assets": assets})
            except Exception as e:
                self._json({"current": VERSION, "error": str(e)}, 502)
        else:
            self._json({"error": "not found"}, 404)

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        if self.path == "/pick-folder":
            try:
                path = pick_folder(data.get("initialDir", ""))
                return self._json({"path": path or ""})
            except Exception as e:
                return self._json({"error": str(e)}, 500)
        if self.path != "/agent/run":
            return self._json({"error": "not found"}, 404)
        provider = data.get("provider", "openrouter")
        key = data.get("apiKey") or os.environ.get("OPENROUTER_API_KEY", "")
        model = data.get("model", "")
        workspace = data.get("workspace") or os.getcwd()
        prompt = data.get("prompt", "")
        mode = "plan" if data.get("mode") == "plan" else "build"
        base_url = data.get("baseUrl") or os.environ.get("OLLAMA_BASE_URL") or "http://127.0.0.1:11434"
        if provider not in PROVIDERS or not model or not prompt or (provider != "ollama" and not key):
            return self._json({"error": "provider, model, prompt required (apiKey required except for ollama)"}, 400)
        if mode == "plan":
            system_prompt = (
                f"You are Bag-v1 Agent in PLAN mode. Workspace: {workspace}. "
                "Investigate with list_files and read_file only. Produce a concrete, ordered plan of the "
                "changes you would make. Do NOT claim to have modified files or run commands; write_file "
                "and run_command are disabled in plan mode."
            )
            tools = PLAN_TOOLS
        else:
            system_prompt = f"You are Bag-v1 Agent. Workspace: {workspace}. Build what the user asks using the tools. Finish with a short summary."
            tools = TOOLS
        messages = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": prompt},
        ]
        log = []
        try:
            for _ in range(MAX_ITERS):
                resp = call_model(provider, key, model, messages, base_url=base_url, tool_list=tools)
                msg = resp["choices"][0]["message"]
                messages.append(msg)
                calls = msg.get("tool_calls") or []
                if not calls:
                    return self._json({"status": "done", "reply": msg.get("content", ""), "log": log, "mode": mode})
                for call in calls:
                    fn = call["function"]
                    args = json.loads(fn.get("arguments") or "{}")
                    log.append({"tool": fn["name"], "args": args})
                    result = exec_tool(fn["name"], args, workspace, mode)
                    messages.append({"role": "tool", "tool_call_id": call["id"], "content": result})
            return self._json({"status": "iter_limit", "log": log, "mode": mode})
        except urllib.error.HTTPError as e:
            return self._json({"error": e.read().decode()[:500]}, 502)
        except Exception as e:
            return self._json({"error": str(e)}, 500)

if __name__ == "__main__":
    print(f"[bag-v1 agent] http://127.0.0.1:{PORT}", flush=True)
    HTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
