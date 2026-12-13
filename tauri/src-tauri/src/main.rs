#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod assets;
mod host;
mod launch;
mod native;
mod remote;
mod window;

use std::{
    path::PathBuf,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::Duration,
};
use tauri::{Manager, RunEvent, WindowEvent};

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
    // Lancé depuis l'écran de démarrage : c'est lui qui affiche l'erreur.
    if launch::announce(Err(message)) {
        std::process::exit(1);
    }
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
        .invoke_handler(tauri::generate_handler![host::host_connect, host::host_send, host::local_send, window::window_control])
        .setup(move |app| {
            let host = host::Host::start(app.handle().clone(), &root, remote.clone()).unwrap_or_else(|error| fail(&error));
            app.manage(host);
            // En local, c'est main.js qui demande les fenêtres (reprise de la session précédente).
            if remote.is_some() {
                window::open(app.handle(), "main", &serde_json::json!({ "title": title }))?;
                launch::announce(Ok(()));
            }
            Ok(())
        })
        .on_window_event(move |window, event| {
            let app = window.app_handle();
            let host = app.state::<host::Host>();
            match event {
                // main.js décide : une fenêtre secondaire demande d'abord que faire de ses espaces.
                WindowEvent::CloseRequested { api, .. } if host.remote.is_none() => {
                    api.prevent_close();
                    host.send(serde_json::json!({ "type": "close", "window": host::id(window.label()) }).to_string());
                }
                // Workspace distant : l'interface enregistre d'abord son état, puis le serveur est quitté.
                WindowEvent::CloseRequested { api, .. } => {
                    if !closing.swap(true, Ordering::SeqCst) && host.close() {
                        api.prevent_close();
                        let app = app.clone();
                        thread::spawn(move || {
                            thread::sleep(Duration::from_secs(5));
                            app.exit(0);
                        });
                    }
                }
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => window::report(app, window.label()),
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("démarrage de RobotConsole")
        .run(|app, event| {
            // Dernière fenêtre fermée : Node finit d'écrire l'état puis demande l'arrêt (« Q »).
            let RunEvent::ExitRequested { code: None, api, .. } = event else { return };
            if app.state::<host::Host>().remote.is_none() {
                api.prevent_exit();
                let app = app.clone();
                thread::spawn(move || {
                    thread::sleep(Duration::from_secs(10));
                    if app.webview_windows().is_empty() {
                        app.exit(0);
                    }
                });
            }
        });
}
