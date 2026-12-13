//! Fenêtres de l'interface. En local, main.js les crée et les détruit à la demande ; la fenêtre « wN »
//! correspond à sa fenêtre numéro N. Pour un workspace distant, il n'y a que la fenêtre « main ».

use crate::host::{self, Host};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Monitor, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Position demandée, seulement si la barre de titre reste attrapable sur l'un des écrans actuels.
fn visible(monitors: &[Monitor], x: f64, y: f64) -> bool {
    monitors.iter().any(|monitor| {
        let scale = monitor.scale_factor();
        let position = monitor.position().to_logical::<f64>(scale);
        let size = monitor.size().to_logical::<f64>(scale);
        x + 100.0 > position.x && x < position.x + size.width && y + 50.0 > position.y && y < position.y + size.height
    })
}

pub fn open(app: &AppHandle, label: &str, args: &Value) -> Result<(), String> {
    let number = |key: &str| args.get(key).and_then(Value::as_f64);
    // L'écran de démarrage a sa propre barre de titre, sur tous les systèmes.
    let splash = args.get("page").and_then(Value::as_str) == Some("splash");
    let page = if splash { "splash" } else { "index" };
    let url = tauri::Url::parse(&format!("app://localhost/renderer/{page}.html")).map_err(|e| e.to_string())?;
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::CustomProtocol(url))
        .title(args.get("title").and_then(Value::as_str).unwrap_or("RobotConsole"))
        .inner_size(number("width").unwrap_or(1400.0), number("height").unwrap_or(900.0))
        .min_inner_size(760.0, if splash { 500.0 } else { 480.0 })
        .maximized(args.get("maximized").and_then(Value::as_bool).unwrap_or(false))
        // Sans cela, Tauri intercepte le glisser-déposer des onglets et des espaces.
        .disable_drag_drop_handler();
    // Windows : l'en-tête de l'interface remplace la barre de titre (web/titlebar.js).
    if splash {
        builder = builder.decorations(false).center();
    } else if cfg!(windows) {
        builder = builder.decorations(false);
    }
    // macOS : les trois boutons du système restent, posés sur l'en-tête.
    #[cfg(target_os = "macos")]
    if !splash {
        builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    }
    if let (Some(x), Some(y)) = (number("x"), number("y")) {
        if visible(&app.available_monitors().unwrap_or_default(), x, y) {
            builder = builder.position(x, y);
        }
    }
    builder.build().map_err(|e| e.to_string())?;
    report(app, label);
    Ok(())
}

/// Boutons de la barre de titre ; renvoie vrai si la fenêtre est agrandie.
#[tauri::command]
pub fn window_control(window: WebviewWindow, action: String) -> Result<bool, String> {
    let maximized = window.is_maximized().map_err(|e| e.to_string())?;
    match action.as_str() {
        "minimize" => window.minimize(),
        "maximize" if maximized => window.unmaximize(),
        "maximize" => window.maximize(),
        "close" => window.close(),
        _ => Ok(()),
    }
    .map_err(|e| e.to_string())?;
    Ok(maximized)
}

/// Indique à main.js où se trouve la fenêtre : il l'enregistre pour la rouvrir au même endroit.
pub fn report(app: &AppHandle, label: &str) {
    let host = app.state::<Host>();
    let Some(window) = app.get_webview_window(label) else { return };
    if host.remote.is_some() {
        return;
    }
    let (Ok(position), Ok(size), Ok(scale)) = (window.outer_position(), window.inner_size(), window.scale_factor()) else { return };
    let (position, size) = (position.to_logical::<f64>(scale), size.to_logical::<f64>(scale));
    host.send(
        json!({
            "type": "bounds", "window": host::id(label),
            "x": position.x.round(), "y": position.y.round(), "width": size.width.round(), "height": size.height.round(),
            "maximized": window.is_maximized().unwrap_or(false), "minimized": window.is_minimized().unwrap_or(false),
        })
        .to_string(),
    );
}
