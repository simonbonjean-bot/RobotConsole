#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod assets;
mod host;
mod native;
mod remote;

use std::{
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::Duration,
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

/// Dossier du dépôt : main.js, renderer/ et node_modules/. Variable d'environnement, sinon celui de la compilation.
fn root() -> PathBuf {
    std::env::var_os("ROBOTCONSOLE_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../.."))
}

/// Workspace distant demandé par « --remote hôte:/chemin » ou ROBOTCONSOLE_REMOTE.
fn requested_remote(root: &std::path::Path) -> Result<Option<remote::Remote>, String> {
    let mut args = std::env::args().skip_while(|a| a != "--remote");
    let text = match args.next() {
        Some(_) => Some(args.next().ok_or("--remote attend hôte:/chemin")?),
        None => std::env::var("ROBOTCONSOLE_REMOTE").ok().filter(|v| !v.is_empty()),
    };
    text.map(|text| remote::parse(&text, root.to_path_buf())).transpose()
}

fn fail(message: &str) -> ! {
    eprintln!("{message}");
    if std::env::var_os("ROBOTCONSOLE_QUIET").is_none() {
        rfd::MessageDialog::new().set_title("RobotConsole").set_description(message).show();
    }
    std::process::exit(1);
}

fn main() {
    let closing = AtomicBool::new(false);
    let root = root();
    let files = root.clone();
    let remote = requested_remote(&root).unwrap_or_else(|error| fail(&error));
    let title = remote.as_ref().map_or_else(|| "RobotConsole".to_string(), |r| format!("RobotConsole — {}", r.target));
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("app", move |context, request, responder| {
            assets::serve(context.app_handle(), context.webview_label(), &files, request, responder)
        })
        .invoke_handler(tauri::generate_handler![host::host_connect, host::host_send, host::local_send])
        .setup(move |app| {
            let host = host::Host::start(app.handle().clone(), &root, remote.clone()).unwrap_or_else(|error| fail(&error));
            app.manage(host);
            let url = tauri::Url::parse("app://localhost/renderer/index.html")?;
            WebviewWindowBuilder::new(app, "main", WebviewUrl::CustomProtocol(url))
                .title(&title)
                .inner_size(1400.0, 900.0)
                .min_inner_size(760.0, 480.0)
                // Sans cela, Tauri intercepte le glisser-déposer des onglets et des espaces.
                .disable_drag_drop_handler()
                .build()?;
            Ok(())
        })
        .on_window_event(move |window, event| {
            let WindowEvent::CloseRequested { api, .. } = event else { return };
            if closing.swap(true, Ordering::SeqCst) {
                return;
            }
            // L'interface enregistre d'abord son état, puis Node demande l'arrêt.
            let app = window.app_handle().clone();
            if app.state::<host::Host>().close() {
                api.prevent_close();
                thread::spawn(move || {
                    thread::sleep(Duration::from_secs(5));
                    app.exit(0);
                });
            }
        })
        .run(tauri::generate_context!())
        .expect("démarrage de RobotConsole");
}
