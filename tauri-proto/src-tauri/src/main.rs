#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod browser;
mod pty;
mod snapshot;

fn main() {
    tauri::Builder::default()
        .manage(pty::Terminals::default())
        .invoke_handler(tauri::generate_handler![
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            browser::browser_open,
            browser::browser_bounds,
            browser::browser_close,
            browser::browser_cover,
            browser::browser_uncover,
        ])
        .run(tauri::generate_context!())
        .expect("démarrage de l'application");
}
