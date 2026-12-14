#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_shell::process::CommandChild;
use tauri_plugin_shell::ShellExt;

struct SidecarState(Mutex<Option<CommandChild>>);

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(SidecarState(Mutex::new(None)))
        .setup(|app| {
            // Spawn embedded Go core in local mode when sidecar binary is bundled.
            if let Ok(cmd) = app.shell().sidecar("flowdeck-core") {
                if let Ok((_rx, child)) = cmd
                    .args(["--mode=local", "--addr=127.0.0.1:18420"])
                    .spawn()
                {
                    if let Ok(mut guard) = app.state::<SidecarState>().0.lock() {
                        *guard = Some(child);
                    }
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                if let Ok(mut guard) = window.state::<SidecarState>().0.lock() {
                    if let Some(child) = guard.take() {
                        let _ = child.kill();
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running FlowDeck desktop application");
}
