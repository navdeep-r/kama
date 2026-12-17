use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Runtime,
};

#[cfg(target_os = "android")]
use tauri::{plugin::PluginHandle, Manager};

#[cfg(target_os = "android")]
struct AndroidSessions<R: Runtime>(PluginHandle<R>);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("kama-sessions")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            app.manage(AndroidSessions(api.register_android_plugin(
                "com.khacks.mobileapp",
                "SessionPlugin",
            )?));
            #[cfg(not(target_os = "android"))]
            let _ = (app, api);
            Ok(())
        })
        .build()
}

#[tauri::command]
pub async fn read_refresh_token<R: Runtime>(
    app: AppHandle<R>,
    origin: String,
) -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    {
        #[derive(serde::Deserialize)]
        struct StoredToken {
            token: Option<String>,
        }
        let result: StoredToken = app
            .state::<AndroidSessions<R>>()
            .0
            .run_mobile_plugin_async("read", serde_json::json!({ "origin": origin }))
            .await
            .map_err(|_| "Could not open secure session storage".to_owned())?;
        Ok(result.token)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, origin);
        Ok(None)
    }
}

#[tauri::command]
pub async fn write_refresh_token<R: Runtime>(
    app: AppHandle<R>,
    origin: String,
    token: Option<String>,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        app.state::<AndroidSessions<R>>()
            .0
            .run_mobile_plugin_async::<serde_json::Value>(
                "write",
                serde_json::json!({ "origin": origin, "token": token }),
            )
            .await
            .map_err(|_| "Could not save secure session storage".to_owned())?;
    }
    #[cfg(not(target_os = "android"))]
    let _ = (app, origin, token);
    Ok(())
}
