#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::Command;

/// Restart the local services so new API keys take effect. Fire-and-forget
/// with elevation; the UI health-polls until services are back.
#[tauri::command]
fn restart_services() -> Result<(), String> {
    let script = "Restart-Service BagV1.Web -ErrorAction SilentlyContinue; Restart-Service BagV1.Agent -ErrorAction SilentlyContinue";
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

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![restart_services])
        .run(tauri::generate_context!())
        .expect("error while running Bag-v1 desktop application");
}
