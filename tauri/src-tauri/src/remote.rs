//! Workspace distant : connexion SSH (clés uniquement) au démon « robotconsole-server ».

use crate::host::{self, Link};
use serde_json::Value;
use std::{
    path::PathBuf,
    process::Command,
    thread,
    time::{Duration, Instant},
};

/// Version du protocole, identique à celle de server/paths.js.
const PROTOCOL: u64 = 1;

#[derive(Clone, Debug, PartialEq)]
pub struct Remote {
    pub target: String,
    pub folder: String,
    pub root: PathBuf,
}

/// « [utilisateur@]hôte:/chemin/absolu »
pub fn parse(text: &str, root: PathBuf) -> Result<Remote, String> {
    let (target, folder) = text.split_once(':').ok_or("Format attendu : hôte:/chemin/du/workspace")?;
    // Un hôte commençant par « - » serait lu par ssh comme une option.
    if target.is_empty() || target.starts_with('-') || target.chars().any(char::is_whitespace) {
        return Err(format!("Hôte invalide : {target}"));
    }
    let drive = folder.as_bytes().get(1) == Some(&b':'); // vérifications sur un « serveur » Windows
    if !(folder.starts_with('/') || drive) || folder.contains(['\n', '\r']) {
        return Err("Le chemin du workspace doit être absolu.".into());
    }
    Ok(Remote { target: target.into(), folder: folder.into(), root })
}

fn quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

impl Remote {
    /// « ssh », ou le programme de remplacement des vérifications (tableau JSON).
    fn ssh(&self) -> Command {
        let replacement = std::env::var("ROBOTCONSOLE_SSH").ok().and_then(|v| serde_json::from_str::<Vec<String>>(&v).ok());
        let mut words = replacement.unwrap_or_else(|| vec!["ssh".into()]).into_iter();
        let mut command = Command::new(words.next().unwrap_or_else(|| "ssh".into()));
        command.args(words);
        command.args(["-o", "BatchMode=yes", "-o", "ServerAliveInterval=10", "-o", "ServerAliveCountMax=3", "-T"]);
        command
    }

    /// Attend la poignée de main du démon ; renvoie aussi le système du serveur.
    pub fn connect(&self) -> Result<(Link, String), String> {
        let mut command = self.ssh();
        command
            .arg(&self.target)
            .arg(format!("\"$HOME/.local/bin/robotconsole-server\" attach {}", quote(&self.folder)))
            .current_dir(&self.root);
        let mut link = host::spawn(command).map_err(|e| format!("Impossible de lancer ssh : {e}"))?;
        let end = Instant::now() + Duration::from_secs(30);
        let failure = loop {
            match link.output.recv_timeout(end.saturating_duration_since(Instant::now())) {
                // Les lignes précédentes (bannière du serveur) sont ignorées.
                Ok(line) => {
                    let Some(body) = line.strip_prefix("H\t\t") else { continue };
                    let hello: Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
                    if hello["protocol"].as_u64() != Some(PROTOCOL) {
                        break "Versions incompatibles : mettez à jour RobotConsole sur le PC et sur le serveur.".to_string();
                    }
                    let platform = match hello["platform"].as_str() {
                        Some(p @ ("linux" | "darwin" | "win32")) => p.to_string(),
                        _ => break "Système du serveur inconnu.".to_string(),
                    };
                    return Ok((link, platform));
                }
                Err(_) => {
                    thread::sleep(Duration::from_millis(200)); // laisse arriver le message d'erreur
                    break format!("Connexion à {} impossible.\n\n{}", self.target, link.errors.lock().unwrap().trim());
                }
            }
        };
        let _ = link.child.kill();
        let _ = link.child.wait();
        Err(failure)
    }

    /// Retour OAuth du relais : le serveur attend sur son propre 127.0.0.1, on y relie celui du PC.
    pub fn tunnel(&self, port: u16) -> Result<(), String> {
        let mut command = self.ssh();
        command
            .args(["-N", "-o", "ExitOnForwardFailure=yes", "-L", &format!("{port}:127.0.0.1:{port}")])
            .arg(&self.target);
        let mut link = host::spawn(command).map_err(|e| e.to_string())?;
        thread::sleep(Duration::from_millis(1500));
        if let Ok(Some(_)) = link.child.try_wait() {
            return Err(format!("Tunnel SSH impossible : {}", link.errors.lock().unwrap().trim()));
        }
        thread::spawn(move || {
            thread::sleep(Duration::from_secs(5 * 60));
            let _ = link.child.kill();
            let _ = link.child.wait();
        });
        Ok(())
    }
}

/// Port du retour OAuth contenu dans l'adresse de connexion au relais.
pub fn callback_port(url: &str) -> Option<u16> {
    let value = url.split(['?', '&']).find_map(|part| part.strip_prefix("redirect_uri="))?;
    let decoded = percent_encoding::percent_decode_str(value).decode_utf8_lossy();
    decoded.strip_prefix("http://127.0.0.1:")?.split('/').next()?.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_remote_workspace() {
        let remote = parse("dev@serveur:/srv/projet", PathBuf::new()).unwrap();
        assert_eq!((remote.target.as_str(), remote.folder.as_str()), ("dev@serveur", "/srv/projet"));
        assert!(parse("-oProxyCommand=x:/srv", PathBuf::new()).is_err());
        assert!(parse("serveur:projet", PathBuf::new()).is_err());
        assert_eq!(quote("l'été"), "'l'\\''été'");
    }

    #[test]
    fn finds_the_oauth_callback_port() {
        assert_eq!(callback_port("https://relais/device/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A4321%2Fcb&state=x"), Some(4321));
        assert_eq!(callback_port("https://exemple.fr/"), None);
    }
}
