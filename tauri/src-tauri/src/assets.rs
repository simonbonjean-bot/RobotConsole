//! Protocole « app:// » : sert l'interface actuelle depuis le dépôt, avec la passerelle injectée.

use crate::host::Host;
use std::{
    borrow::Cow,
    path::{Path, PathBuf},
    thread,
};
use tauri::{
    http::{header, Method, Request, Response, StatusCode},
    AppHandle, Manager, UriSchemeResponder,
};

const FOLDERS: [&str; 4] = ["renderer", "shared", "node_modules", "build"];
const SCRIPT: &str = "text/javascript; charset=utf-8";

fn reply(status: StatusCode, mime: &str, body: Vec<u8>) -> Response<Cow<'static, [u8]>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Cow::Owned(body))
        .expect("réponse")
}

fn mime(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or_default() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => SCRIPT,
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

/// Fichier demandé, seulement s'il est bien dans l'un des dossiers de l'interface.
fn locate(root: &Path, requested: &str) -> Option<PathBuf> {
    let file = root.join(requested).canonicalize().ok()?;
    FOLDERS.iter().any(|folder| root.join(folder).canonicalize().is_ok_and(|f| file.starts_with(f))).then_some(file)
}

fn load(root: &Path, path: &str, platform: &str, remote: bool) -> Option<(&'static str, Vec<u8>)> {
    let read = |file: &str| std::fs::read_to_string(root.join(file)).ok();
    match path {
        "__bridge/codec.js" => Some((SCRIPT, read("tauri/web/codec.js")?.into_bytes())),
        "__bridge/bridge.js" => {
            // Sur un serveur, les robots restent ouverts au téléphone tant qu'on ne les ferme pas.
            let flags = if remote { "window.ROBOTCONSOLE_REMOTE = true;\nwindow.ROBOTCONSOLE_DEFAULT_REMOTE = 'control';\n" } else { "" };
            let script = read("tauri/web/bridge.js")?.replace("__PLATFORM__", platform);
            Some((SCRIPT, format!("{flags}{script}").into_bytes()))
        }
        "__bridge/titlebar.js" => Some((SCRIPT, read("tauri/web/titlebar.js")?.into_bytes())),
        // preload.js est enveloppé pour que ses constantes ne deviennent pas globales.
        "preload.js" => Some((SCRIPT, format!("window.__preload((require, process) => {{\n{}\n}});\n", read("preload.js")?).into_bytes())),
        "splash-preload.js" => Some((SCRIPT, format!("window.__preload((require, process) => {{\n{}\n}});\n", read("splash-preload.js")?).into_bytes())),
        "renderer/splash.html" => {
            let bridge = "<script src=\"/__bridge/codec.js\"></script>\n<script src=\"/__bridge/bridge.js\"></script>\n<script src=\"/splash-preload.js\"></script>\n<script";
            let text = read(path)?
                .replace("default-src 'self';", "default-src 'self'; connect-src 'self' ipc: http://ipc.localhost;")
                .replacen("<script", bridge, 1);
            Some(("text/html; charset=utf-8", text.into_bytes()))
        }
        "renderer/index.html" => {
            let mut bridge = "<script src=\"/__bridge/codec.js\"></script>\n<script src=\"/__bridge/bridge.js\"></script>\n<script src=\"/preload.js\"></script>\n".to_string();
            if cfg!(windows) {
                bridge.push_str("<script src=\"/__bridge/titlebar.js\"></script>\n");
            }
            bridge.push_str("<script");
            let text = read(path)?
                .replace("default-src 'self';", "default-src 'self'; connect-src 'self' ipc: http://ipc.localhost;")
                .replacen("<script", &bridge, 1);
            Some(("text/html; charset=utf-8", text.into_bytes()))
        }
        _ => {
            let file = locate(root, path)?;
            Some((mime(&file), std::fs::read(&file).ok()?))
        }
    }
}

pub fn serve(app: &AppHandle, webview: &str, root: &Path, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    // Seule l'interface a accès à ces fichiers et aux appels synchrones.
    if webview != "main" && !webview.starts_with('w') {
        return responder.respond(reply(StatusCode::FORBIDDEN, "text/plain", Vec::new()));
    }
    let path = percent_encoding::percent_decode_str(request.uri().path().trim_start_matches('/')).decode_utf8_lossy().into_owned();
    if path == "__sync" && request.method() == Method::POST {
        let id = request.uri().query().and_then(|q| q.strip_prefix("id=")).unwrap_or_default().to_string();
        let line = String::from_utf8_lossy(request.body()).into_owned();
        let receiver = app.state::<Host>().request(webview, id, line);
        thread::spawn(move || match Host::wait(receiver) {
            Some(value) => responder.respond(reply(StatusCode::OK, "application/json", value.into_bytes())),
            None => responder.respond(reply(StatusCode::GATEWAY_TIMEOUT, "text/plain", Vec::new())),
        });
        return;
    }
    let root = root.to_path_buf();
    let host = app.state::<Host>();
    let (platform, remote) = (host.platform(), host.remote.is_some());
    thread::spawn(move || match load(&root, &path, &platform, remote) {
        Some((mime, body)) => responder.respond(reply(StatusCode::OK, mime, body)),
        None => responder.respond(reply(StatusCode::NOT_FOUND, "text/plain", Vec::new())),
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host::PLATFORM;

    fn root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
    }

    #[test]
    fn serves_only_interface_folders() {
        assert!(locate(&root(), "renderer/app.js").is_some());
        assert!(locate(&root(), "main.js").is_none());
        assert!(locate(&root(), "renderer/../main.js").is_none());
    }

    #[test]
    fn serves_the_splash_screen_with_its_bridge() {
        let (_, html) = load(&root(), "renderer/splash.html", PLATFORM, false).unwrap();
        let html = String::from_utf8(html).unwrap();
        assert!(html.find("/splash-preload.js").unwrap() < html.find("splash.js\"").unwrap());
        assert!(html.contains("ipc.localhost"));
    }

    #[test]
    fn injects_the_bridge_before_the_interface() {
        let (_, html) = load(&root(), "renderer/index.html", PLATFORM, false).unwrap();
        let html = String::from_utf8(html).unwrap();
        assert!(html.find("/preload.js").unwrap() < html.find("../shared/platform.js").unwrap());
        assert!(html.contains("ipc.localhost"));
    }
}
