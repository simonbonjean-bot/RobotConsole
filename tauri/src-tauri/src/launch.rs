//! Ouvre un workspace distant depuis l'interface : un second processus « --remote », qui garde sa propre
//! connexion et survit à la fermeture de celui-ci. Il annonce sur sa sortie s'il s'est connecté.

use crate::remote;
use std::{
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::Duration,
};

const ANNOUNCE: &str = "ROBOTCONSOLE_ANNOUNCE";
const READY: &str = "ROBOTCONSOLE-READY";
const ERROR: &str = "ROBOTCONSOLE-ERROR ";

/// Processus lancés, pour ne pas ouvrir deux fois le même workspace.
static OPENED: Mutex<Vec<(String, Child)>> = Mutex::new(Vec::new());

/// Côté processus lancé : renvoie vrai si quelqu'un attend l'annonce.
pub fn announce(result: Result<(), &str>) -> bool {
    if std::env::var_os(ANNOUNCE).is_none() {
        return false;
    }
    let line = match result {
        Ok(()) => READY.to_string(),
        Err(message) => format!("{ERROR}{}", serde_json::json!(message)),
    };
    let mut out = std::io::stdout();
    let _ = writeln!(out, "{line}").and_then(|()| out.flush());
    true
}

pub fn open(target: &str, folder: &str) -> Result<(), String> {
    let request = format!("{target}:{folder}");
    remote::parse(&request, PathBuf::new())?;
    {
        let mut opened = OPENED.lock().unwrap();
        opened.retain_mut(|(_, child)| matches!(child.try_wait(), Ok(None)));
        if opened.iter().any(|(name, _)| *name == request) {
            return Err("Ce workspace est déjà ouvert.".into());
        }
    }
    let program = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut child = Command::new(program)
        .args(["--remote", &request])
        .env(ANNOUNCE, "1")
        .env_remove("ROBOTCONSOLE_REMOTE")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Impossible d'ouvrir le workspace : {e}"))?;
    let stdout = child.stdout.take().expect("stdout");
    let (sender, lines) = mpsc::channel();
    thread::spawn(move || {
        // La lecture continue après l'annonce : un tuyau fermé ferait échouer les écritures suivantes.
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            let _ = sender.send(line);
        }
    });
    let failure = loop {
        match lines.recv_timeout(Duration::from_secs(60)) {
            Ok(line) if line == READY => {
                OPENED.lock().unwrap().push((request, child));
                return Ok(());
            }
            Ok(line) => {
                if let Some(text) = line.strip_prefix(ERROR) {
                    break serde_json::from_str(text).unwrap_or_else(|_| text.to_string());
                }
            }
            Err(_) => break "La connexion au serveur n'a pas abouti.".to_string(),
        }
    };
    let _ = child.kill();
    let _ = child.wait();
    Err(failure)
}
