use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Runtime,
};

#[cfg(target_os = "android")]
use tauri::{plugin::PluginHandle, Manager};

#[cfg(target_os = "android")]
struct AndroidExports<R: Runtime>(PluginHandle<R>);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("kama-exports")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            app.manage(AndroidExports(
                api.register_android_plugin("com.khacks.mobileapp", "ExportPlugin")?,
            ));
            #[cfg(not(target_os = "android"))]
            let _ = (app, api);
            Ok(())
        })
        .build()
}

#[tauri::command]
pub async fn export_banking_file<R: Runtime>(
    app: AppHandle<R>,
    payload: serde_json::Value,
) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        app.state::<AndroidExports<R>>()
            .0
            .run_mobile_plugin_async::<serde_json::Value>("export", payload)
            .await
            .map(|_| ())
            .map_err(|_| "Could not export the Kama file".to_owned())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, payload);
        Err("Native export is unavailable on this device".to_owned())
    }
}
