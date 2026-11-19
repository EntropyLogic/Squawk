pub mod profile;
pub mod store;
pub mod util;

use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeStatus {
    app: &'static str,
    hardware_writes_enabled: bool,
    driver_backends_connected: bool,
    message: &'static str,
}

#[tauri::command]
fn native_status() -> NativeStatus {
    NativeStatus {
        app: "Squawk",
        hardware_writes_enabled: false,
        driver_backends_connected: false,
        message: "Native shell initialized; device integrations require separately verified adapters.",
    }
}

pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![native_status])
        .run(tauri::generate_context!())
        .expect("failed to start Squawk desktop application");
}
