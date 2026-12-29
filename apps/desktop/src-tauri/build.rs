const COMMANDS: &[&str] = &[
    "verxl_provider_request",
    "verxl_update_info",
    "verxl_update_check",
    "verxl_node_signin",
    "verxl_node_signout",
    "verxl_node_saved_token",
    "verxl_chat_sig_save",
    "verxl_chat_sig_load",
    "verxl_chat_sig_clear",
    "verxl_node_info",
    "verxl_provider_info",
    "verxl_provider_recheck",
    "verxl_provider_start",
    "verxl_provider_install",
    "verxl_provider_pull",
    "verxl_provider_cancel",
    "verxl_provider_remove",
    "verxl_provider_share",
    "verxl_agent_info",
    "verxl_agent_settings",
    "verxl_agent_pick_folder",
    "verxl_agent_start",
    "verxl_agent_send",
    "verxl_agent_stop",
    "verxl_agent_sessions",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to build tauri app manifest");
}
