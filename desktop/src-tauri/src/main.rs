#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_shell::process::CommandChild;
use tauri_plugin_shell::ShellExt;

struct SidecarState(Mutex<Option<CommandChild>>);

fn kill_sidecar(app: &tauri::AppHandle) {
    if let Ok(mut guard) = app.state::<SidecarState>().0.lock() {
        if let Some(child) = guard.take() {
            let _ = child.kill();
        }
    }
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(SidecarState(Mutex::new(None)))
        .setup(|app| {
            match app.shell().sidecar("flowdeck-core") {
                Ok(cmd) => match cmd
                    .args(["--mode=local", "--addr=127.0.0.1:18420"])
                    .spawn()
                {
                    Ok((_rx, child)) => {
                        if let Ok(mut guard) = app.state::<SidecarState>().0.lock() {
                            *guard = Some(child);
                        }
                    }
                    Err(err) => {
                        eprintln!("[flowdeck-desktop] failed to spawn flowdeck-core sidecar: {err}");
                    }
                },
                Err(err) => {
                    eprintln!("[flowdeck-desktop] sidecar binary not found: {err}");
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                kill_sidecar(window.app_handle());
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building FlowDeck desktop application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            kill_sidecar(app_handle);
        }
    });
}
