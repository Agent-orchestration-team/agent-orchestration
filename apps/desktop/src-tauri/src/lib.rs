mod agent_task;
#[cfg(target_os = "macos")]
mod macos_chrome;
mod reception;
mod workspace;

fn project_root() -> &'static std::path::Path {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(3)
        .expect("desktop manifest must be in apps/desktop/src-tauri")
}

pub fn register_commands<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.invoke_handler(tauri::generate_handler![
        reception::receive_user_input,
        agent_task::agent_task,
        workspace::workspace_query
    ])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    register_commands(tauri::Builder::default())
        .setup(|_app| {
            // macOS keeps AppKit's traffic lights, re-centred in the web titlebar.
            #[cfg(target_os = "macos")]
            {
                use tauri::Manager;
                if let Some(window) = _app.get_webview_window("main") {
                    macos_chrome::install(&window)?;
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Exit = _event {
                macos_chrome::uninstall();
            }
        });
}
