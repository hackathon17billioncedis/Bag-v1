#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Restart the local services so new API keys take effect. Fire-and-forget
/// with elevation; the UI health-polls until services are back.
#[tauri::command]
fn restart_services() -> Result<(), String> {
    let script = "Restart-Service BagV2.Web -ErrorAction SilentlyContinue; Restart-Service BagV2.Agent -ErrorAction SilentlyContinue";
    let command = Command::new("powershell")
        .args([
            "-NoProfile",
            "-WindowStyle",
            "Hidden",
            "-Command",
            &format!("Start-Process -Verb RunAs powershell -ArgumentList '-NoProfile -WindowStyle Hidden -Command \"{script}\"'"),
        ])
        .spawn();
    match command {
        Ok(_) => Ok(()),
        Err(e) => Err(format!("could not start an elevated restart: {e}")),
    }
}

/// Open the native Windows folder picker and return the chosen path
/// (empty string if cancelled). Uses WinForms so no extra crate is needed.
#[tauri::command]
fn pick_workspace_folder() -> Result<String, String> {
    let script = r#"
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = 'Choose the workspace folder for Agent mode'
$dialog.ShowNewFolderButton = $true
if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::Out.Write($dialog.SelectedPath)
}
"#;
    let output = Command::new("powershell")
        .args(["-NoProfile", "-STA", "-Command", script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| format!("could not open folder picker: {e}"))?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

/// Keep in sync with the window URL in tauri.conf.json.
const WEB_PORT: u16 = 3002;
const AGENT_PORT: u16 = 8100;

fn port_open(port: u16) -> bool {
    TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}").parse().unwrap(),
        Duration::from_millis(300),
    )
    .is_ok()
}

fn is_web_dir(dir: &Path) -> bool {
    dir.join("node_modules")
        .join("next")
        .join("dist")
        .join("bin")
        .join("next")
        .exists()
        || dir.join("server.js").exists()
}

/// Find the Bag-v2 web app (Next.js) directory on this machine.
fn find_web_dir() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(dir) = std::env::var("BAGV2_APP_DIR") {
        candidates.push(PathBuf::from(dir));
    }
    if let Ok(dir) = std::env::var("BAGV1_APP_DIR") {
        candidates.push(PathBuf::from(dir));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("web"));
            candidates.push(exe_dir.to_path_buf());
        }
    }
    candidates.push(PathBuf::from(r"C:\ProgramData\Bag-v2\app"));
    candidates.push(PathBuf::from(r"C:\ProgramData\Bag-v1\app"));
    // Development / local repo fallback.
    candidates.push(PathBuf::from(r"C:\Users\Bag-5\Desktop\Bag-v2"));
    candidates.push(PathBuf::from(r"C:\Users\Bag-5\Desktop\Bag-v1"));
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd);
    }

    candidates.into_iter().find(|d| is_web_dir(d))
}

fn find_node() -> Option<PathBuf> {
    if let Ok(path) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path) {
            let exe = dir.join(if cfg!(windows) { "node.exe" } else { "node" });
            if exe.exists() {
                return Some(exe);
            }
        }
    }
    let fallback = PathBuf::from(r"C:\Program Files\nodejs\node.exe");
    if fallback.exists() {
        return Some(fallback);
    }
    None
}

fn spawn_web_server() -> Option<Child> {
    let dir = find_web_dir()?;
    let node = find_node()?;

    let mut cmd = Command::new(node);
    if dir.join("server.js").exists() {
        cmd.arg("server.js");
    } else {
        cmd.arg("node_modules/next/dist/bin/next")
            .arg("start")
            .arg("-p")
            .arg(WEB_PORT.to_string())
            .arg("--hostname")
            .arg("127.0.0.1");
    }
    cmd.current_dir(&dir)
        .env("NODE_ENV", "production")
        .env("PORT", WEB_PORT.to_string())
        .env("HOSTNAME", "127.0.0.1")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    match cmd.spawn() {
        Ok(child) => Some(child),
        Err(e) => {
            log_line(&format!("spawn error: {e}"));
            None
        }
    }
}

fn log_line(msg: &str) {
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(std::env::temp_dir().join("bagv2-desktop.log"))
    {
        let _ = writeln!(f, "{msg}");
    }
}

fn find_agent_script() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("agent").join("agent_service.py"));
        }
    }
    if let Ok(dir) = std::env::var("BAGV2_APP_DIR") {
        candidates.push(PathBuf::from(dir).join("agent").join("agent_service.py"));
    }
    if let Ok(dir) = std::env::var("BAGV1_APP_DIR") {
        candidates.push(PathBuf::from(dir).join("agent").join("agent_service.py"));
    }
    candidates.push(PathBuf::from(r"C:\Users\Bag-5\Desktop\Bag-v2\agent\agent_service.py"));
    candidates.push(PathBuf::from(r"C:\Users\Bag-5\Desktop\Bag-v1\agent\agent_service.py"));
    candidates.into_iter().find(|p| p.exists())
}

fn spawn_agent_service() -> Option<Child> {
    let script = find_agent_script()?;
    let dir = script.parent()?.parent()?.to_path_buf();
    let mut cmd = Command::new("python");
    cmd.arg(&script)
        .current_dir(&dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    match cmd.spawn() {
        Ok(child) => {
            log_line(&format!("spawned agent service pid {}", child.id()));
            Some(child)
        }
        Err(e) => {
            log_line(&format!("agent spawn error: {e}"));
            None
        }
    }
}

fn start_agent_service() -> Option<Child> {
    if port_open(AGENT_PORT) {
        log_line(&format!("port {AGENT_PORT} already open"));
        return None;
    }
    spawn_agent_service()
}

fn start_web_server() -> Option<Child> {
    if port_open(WEB_PORT) {
        log_line(&format!("port {WEB_PORT} already open"));
        return None;
    }
    match find_web_dir() {
        Some(d) => log_line(&format!("web dir: {}", d.display())),
        None => log_line("web dir: NOT FOUND"),
    }
    match find_node() {
        Some(n) => log_line(&format!("node: {}", n.display())),
        None => log_line("node: NOT FOUND"),
    }
    match spawn_web_server() {
        Some(child) => {
            log_line(&format!("spawned web server pid {}", child.id()));
            Some(child)
        }
        None => {
            log_line("spawn failed");
            None
        }
    }
}

fn main() {
    // Start the local web service before the window opens so the loading
    // screen finishes quickly instead of waiting forever on port 3100.
    let web_child = Arc::new(Mutex::new(start_web_server()));
    let agent_child = Arc::new(Mutex::new(start_agent_service()));
    let child_for_exit = Arc::clone(&web_child);
    let agent_for_exit = Arc::clone(&agent_child);

    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![restart_services, pick_workspace_folder])
        .build(tauri::generate_context!())
        .expect("error while running Bag-v2 desktop application")
        .run(move |_app, event| {
            if let tauri::RunEvent::Exit = event {
                for slot in [&child_for_exit, &agent_for_exit] {
                    let child = match slot.lock() {
                        Ok(mut guard) => guard.take(),
                        Err(_) => None,
                    };
                    if let Some(mut child) = child {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
            }
        });
}
