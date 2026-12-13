//! Fonctions natives demandées par Node : dialogues, presse-papiers, corbeille, ouverture de fichiers.

use crate::host::{self, Host};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{path::PathBuf, thread};
use tauri::{AppHandle, Manager};

#[derive(Deserialize)]
struct Request {
    id: u64,
    op: String,
    #[serde(default)]
    args: Value,
}

pub fn request(app: AppHandle, body: String) {
    // Un fil par demande : un dialogue ouvert ne doit pas retenir les messages des terminaux.
    thread::spawn(move || {
        let Ok(request) = serde_json::from_str::<Request>(&body) else { return };
        let reply = match run_for(&app, &request.op, &request.args) {
            Ok(value) => json!({ "type": "native", "id": request.id, "ok": true, "value": value }),
            Err(error) => json!({ "type": "native", "id": request.id, "ok": false, "error": error }),
        };
        app.state::<Host>().send(reply.to_string());
    });
}

/// Un serveur distant n'agit sur ce PC que pour les dialogues, le presse-papiers et les liens web :
/// jamais sur ses fichiers.
fn run_for(app: &AppHandle, op: &str, args: &Value) -> Result<Value, String> {
    if let Some(remote) = &app.state::<Host>().remote {
        match op {
            "messageBox" | "clipboardRead" | "clipboardWrite" => {}
            "openExternal" => {
                if let Some(port) = crate::remote::callback_port(text(args, "url")) {
                    remote.tunnel(port)?;
                }
            }
            _ => return Err(format!("fonction refusée à un serveur distant : {op}")),
        }
    }
    run(app, op, args)
}

fn text<'a>(args: &'a Value, key: &str) -> &'a str {
    args.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn list<'a>(args: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    args.get(key).and_then(Value::as_array).into_iter().flatten()
}

fn flag(args: &Value, key: &str) -> bool {
    args.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn run(app: &AppHandle, op: &str, args: &Value) -> Result<Value, String> {
    let fail = |e: &dyn std::fmt::Display| e.to_string();
    let label = || host::label(text(args, "window"));
    let window = || app.get_webview_window(&label()).ok_or("fenêtre fermée".to_string());
    match op {
        "clipboardRead" => {
            let mut clipboard = arboard::Clipboard::new().map_err(|e| fail(&e))?;
            Ok(json!(clipboard.get_text().unwrap_or_default()))
        }
        "clipboardWrite" => {
            arboard::Clipboard::new().and_then(|mut c| c.set_text(text(args, "text"))).map_err(|e| fail(&e))?;
            Ok(Value::Null)
        }
        "openExternal" => {
            let url = text(args, "url");
            if !["http://", "https://", "mailto:"].iter().any(|p| url.starts_with(p)) {
                return Err("adresse refusée".into());
            }
            open::that_detached(url).map_err(|e| fail(&e))?;
            Ok(Value::Null)
        }
        "openPath" => {
            open::that_detached(text(args, "path")).map_err(|e| fail(&e))?;
            Ok(Value::Null)
        }
        "showItem" => {
            let path = PathBuf::from(text(args, "path"));
            open::that_detached(path.parent().ok_or("chemin sans dossier")?).map_err(|e| fail(&e))?;
            Ok(Value::Null)
        }
        "trash" => {
            trash::delete(text(args, "path")).map_err(|e| fail(&e))?;
            Ok(Value::Null)
        }
        "openDialog" => {
            let mut dialog = rfd::FileDialog::new().set_title(text(args, "title"));
            let start = text(args, "defaultPath");
            if !start.is_empty() {
                dialog = dialog.set_directory(start);
            }
            for filter in list(args, "filters") {
                let extensions: Vec<&str> = list(filter, "extensions").filter_map(Value::as_str).collect();
                dialog = dialog.add_filter(text(filter, "name"), &extensions);
            }
            let picked = match (flag(args, "directory"), flag(args, "multiple")) {
                (true, true) => dialog.pick_folders(),
                (true, false) => dialog.pick_folder().map(|p| vec![p]),
                (false, true) => dialog.pick_files(),
                (false, false) => dialog.pick_file().map(|p| vec![p]),
            };
            Ok(json!(picked.unwrap_or_default().iter().map(|p| p.to_string_lossy()).collect::<Vec<_>>()))
        }
        "messageBox" => {
            let buttons: Vec<String> = list(args, "buttons").filter_map(|b| b.as_str().map(String::from)).collect();
            let cancel = args.get("cancelId").and_then(Value::as_u64).unwrap_or(0);
            let layout = match buttons.as_slice() {
                [] => rfd::MessageButtons::Ok,
                [only] => rfd::MessageButtons::OkCustom(only.clone()),
                [first, second] => rfd::MessageButtons::OkCancelCustom(first.clone(), second.clone()),
                [first, second, third, ..] => rfd::MessageButtons::YesNoCancelCustom(first.clone(), second.clone(), third.clone()),
            };
            let result = rfd::MessageDialog::new().set_title(text(args, "title")).set_description(text(args, "message")).set_buttons(layout).show();
            let index = match result {
                rfd::MessageDialogResult::Ok | rfd::MessageDialogResult::Yes => 0,
                rfd::MessageDialogResult::No => 1,
                rfd::MessageDialogResult::Custom(label) => buttons.iter().position(|b| *b == label).map_or(cancel, |i| i as u64),
                rfd::MessageDialogResult::Cancel => cancel,
            };
            Ok(json!(index))
        }
        "winOpen" => {
            crate::window::open(app, &label(), args)?;
            Ok(Value::Null)
        }
        "winMinimize" => {
            window()?.minimize().map_err(|e| fail(&e))?;
            Ok(Value::Null)
        }
        // Refusé à un serveur distant par « run_for » : seul ce PC ouvre des connexions.
        "remoteOpen" => {
            crate::launch::open(text(args, "target"), text(args, "folder"))?;
            Ok(Value::Null)
        }
        "winTitle" => {
            window()?.set_title(text(args, "title")).map_err(|e| fail(&e))?;
            Ok(Value::Null)
        }
        "winShow" => {
            let window = window()?;
            window.unminimize().and_then(|()| window.show()).and_then(|()| window.set_focus()).map_err(|e| fail(&e))?;
            Ok(Value::Null)
        }
        "winMaximize" => {
            window()?.maximize().map_err(|e| fail(&e))?;
            Ok(Value::Null)
        }
        "winDestroy" => {
            app.state::<Host>().forget(&label());
            window()?.destroy().map_err(|e| fail(&e))?;
            Ok(Value::Null)
        }
        _ => Err(format!("fonction native inconnue : {op}")),
    }
}
