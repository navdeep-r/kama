mod export_plugin;
mod gpay_plugin;
mod session_plugin;
mod sms_plugin;

// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_http::init())
        .plugin(sms_plugin::init())
        .plugin(session_plugin::init())
        .plugin(export_plugin::init())
        .plugin(gpay_plugin::init())
        .invoke_handler(tauri::generate_handler![
            greet,
            export_plugin::export_banking_file,
            session_plugin::read_refresh_token,
            session_plugin::write_refresh_token,
            sms_plugin::check_sms_permission,
            sms_plugin::request_sms_permission,
            sms_plugin::scan_financial_sms,
            gpay_plugin::get_gpay_access_status,
            gpay_plugin::open_gpay_notification_access_settings,
            gpay_plugin::list_gpay_transactions,
            gpay_plugin::clear_gpay_transactions
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
