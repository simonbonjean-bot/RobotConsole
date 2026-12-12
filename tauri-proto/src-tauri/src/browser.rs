use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Url, WebviewBuilder, WebviewUrl};

const LABEL: &str = "browser";

#[derive(serde::Deserialize)]
pub struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Bounds {
    fn position(&self) -> LogicalPosition<f64> {
        LogicalPosition::new(self.x, self.y)
    }
    fn size(&self) -> LogicalSize<f64> {
        LogicalSize::new(self.width.max(1.0), self.height.max(1.0))
    }
}

// Commandes asynchrones : créer un webview depuis une commande synchrone bloque WebView2 sous Windows.
#[tauri::command]
pub async fn browser_open(app: AppHandle, url: String, bounds: Bounds) -> Result<(), String> {
    let url = Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("seules les adresses http et https sont acceptées".into());
    }
    if let Some(view) = app.get_webview(LABEL) {
        return view.navigate(url).map_err(|e| e.to_string());
    }
    let window = app.get_window("main").ok_or("fenêtre introuvable")?;
    let builder = WebviewBuilder::new(LABEL, WebviewUrl::External(url));
    window.add_child(builder, bounds.position(), bounds.size()).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn browser_bounds(app: AppHandle, bounds: Bounds) -> Result<(), String> {
    if let Some(view) = app.get_webview(LABEL) {
        view.set_position(bounds.position()).map_err(|e| e.to_string())?;
        view.set_size(bounds.size()).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn browser_close(app: AppHandle) -> Result<(), String> {
    match app.get_webview(LABEL) {
        Some(view) => view.close().map_err(|e| e.to_string()),
        None => Ok(()),
    }
}
