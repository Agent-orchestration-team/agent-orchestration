mod agent_task;
#[cfg(target_os = "macos")]
mod macos_chrome;
mod reception;
pub mod sidecar;
pub mod sidecar_commands;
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
    if let Some(dir) = data_dir_override(std::env::var_os("AGENT_WORKSPACE_DATA_DIR")) {
        return dir;
    }
    use tauri::Manager;
    app.path()
        .app_data_dir()
        .map_err(|_| "DATA_DIR_UNAVAILABLE")
}

/// A relative override is resolved against the app's working directory, because the
/// Runtime (started in `packages/agent-runtime`) receives the folder as an absolute path.
fn data_dir_override(
    value: Option<std::ffi::OsString>,
) -> Option<Result<std::path::PathBuf, &'static str>> {
    let dir = value.filter(|d| !d.is_empty())?;
    Some(std::path::absolute(dir).map_err(|_| "DATA_DIR_UNAVAILABLE"))
}

pub fn register_commands<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.invoke_handler(tauri::generate_handler![
        reception::receive_user_input,
        agent_task::agent_task,
        workspace::workspace_query,
        sidecar_commands::sidecar_run_start,
        sidecar_commands::sidecar_run_cancel
    ])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    register_commands(tauri::Builder::default())
        .setup(|app| {
            use tauri::Manager;
            let manager = sidecar::SidecarManager::for_app(app.handle());
            sidecar_commands::install_step_event_emitter(&manager, app.handle().clone());
            app.manage(manager);
            // macOS keeps AppKit's traffic lights, re-centred in the web titlebar.
            #[cfg(target_os = "macos")]
            {
                if let Some(window) = app.get_webview_window("main") {
                    macos_chrome::install(&window)?;
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                use tauri::Manager;
                if let Some(manager) = app.try_state::<sidecar::SidecarManager>() {
                    manager.shutdown();
                }
                #[cfg(target_os = "macos")]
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
        const KEY: &str = "AGENT_WORKSPACE_DATA_DIR";
        let dir = std::env::temp_dir().join("agent-workspace-override");
        let original = std::env::var_os(KEY);
        // Only this test reads or writes the variable.
        unsafe { std::env::set_var(KEY, &dir) };
        let overridden = super::data_root(handle);
        unsafe { std::env::remove_var(KEY) };
        let fallback = super::data_root(handle);
        if let Some(value) = original {
            unsafe { std::env::set_var(KEY, value) };
        }
        assert_eq!(overridden.unwrap(), dir);
        assert_eq!(fallback.unwrap(), handle.path().app_data_dir().unwrap());
    }

    #[test]
    fn data_dir_override_is_absolute_and_ignores_empty() {
        use std::path::PathBuf;
        assert_eq!(super::data_dir_override(None), None);
        assert_eq!(super::data_dir_override(Some("".into())), None);
        let cwd = std::env::current_dir().unwrap();
        assert_eq!(
            super::data_dir_override(Some("tmp-data/./nested".into())),
            Some(Ok(cwd.join("tmp-data").join("nested")))
        );
        let absolute = std::env::temp_dir().join("agent-workspace-data");
        assert_eq!(
            super::data_dir_override(Some(absolute.clone().into())),
            Some(Ok::<PathBuf, &str>(absolute))
        );
    }
}
