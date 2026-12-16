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

/// Folder for user data such as `desktop-tasks`: the OS app data folder
/// (macOS `~/Library/Application Support/<identifier>`), or `AGENT_WORKSPACE_DATA_DIR` when set.
fn data_root<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<std::path::PathBuf, &'static str> {
    if let Some(dir) = std::env::var_os("AGENT_WORKSPACE_DATA_DIR").filter(|d| !d.is_empty()) {
        return Ok(dir.into());
    }
    use tauri::Manager;
    app.path()
        .app_data_dir()
        .map_err(|_| "DATA_DIR_UNAVAILABLE")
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

#[cfg(test)]
mod tests {
    #[test]
    fn data_root_prefers_override_then_os_app_data_dir() {
        use tauri::Manager;
        let app = tauri::test::mock_app();
        let handle = app.handle();
        let key = "AGENT_WORKSPACE_DATA_DIR";
        // Only this test reads or writes the variable.
        unsafe { std::env::set_var(key, "/tmp/agent-workspace-override") };
        assert_eq!(
            super::data_root(handle).unwrap(),
            std::path::PathBuf::from("/tmp/agent-workspace-override")
        );
        unsafe { std::env::remove_var(key) };
        assert_eq!(
            super::data_root(handle).unwrap(),
            handle.path().app_data_dir().unwrap()
        );
    }
}
