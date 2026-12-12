//! Processus Node qui exécute le backend actuel (main.js), et relais des messages avec la page.

use crate::native;
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Command, Stdio},
    sync::{
        mpsc::{self, Receiver, Sender},
        Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, Manager, State};

#[derive(Default)]
struct Page {
    channel: Option<Channel<String>>,
    backlog: Vec<String>,
}

pub struct Host {
    input: Sender<String>,
    page: Mutex<Page>,
    sync: Mutex<HashMap<String, Sender<String>>>,
}

impl Host {
    pub fn start(app: AppHandle, root: &Path) -> std::io::Result<Host> {
        let node = std::env::var_os("ROBOTCONSOLE_NODE").unwrap_or_else(|| "node".into());
        let mut command = Command::new(node);
        command.arg(root.join("tauri/host/host.js")).current_dir(root).stdin(Stdio::piped()).stdout(Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        let mut child = command.spawn()?;
        let mut stdin = child.stdin.take().expect("stdin");
        let stdout = child.stdout.take().expect("stdout");
        let (input, lines) = mpsc::channel::<String>();
        // Écriture sur un fil dédié : l'ordre est conservé sans jamais bloquer la fenêtre.
        thread::spawn(move || {
            for line in lines {
                if stdin.write_all(line.as_bytes()).and_then(|()| stdin.write_all(b"\n")).is_err() {
                    break;
                }
            }
        });
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                receive(&app, &line);
            }
            let status = child.wait();
            eprintln!("[host] arrêté : {status:?}");
            app.exit(if status.is_ok_and(|s| s.success()) { 0 } else { 1 });
        });
        Ok(Host { input, page: Mutex::default(), sync: Mutex::default() })
    }

    pub fn send(&self, line: String) {
        let _ = self.input.send(line);
    }

    fn to_page(&self, message: String) {
        let mut page = self.page.lock().unwrap();
        match &page.channel {
            Some(channel) => {
                let _ = channel.send(message);
            }
            None => page.backlog.push(message),
        }
    }

    /// Prévient la page que la fenêtre se ferme ; faux si elle n'est pas connectée.
    pub fn close(&self) -> bool {
        let page = self.page.lock().unwrap();
        page.channel.as_ref().is_some_and(|channel| channel.send(r#"{"type":"closing"}"#.into()).is_ok())
    }

    /// Transmet un appel synchrone ; la réponse arrive sur le canal renvoyé.
    pub fn request(&self, id: String, line: String) -> Receiver<String> {
        let (sender, receiver) = mpsc::channel();
        self.sync.lock().unwrap().insert(id, sender);
        self.send(line);
        receiver
    }

    pub fn wait(receiver: Receiver<String>) -> Option<String> {
        receiver.recv_timeout(Duration::from_secs(5)).ok()
    }
}

fn receive(app: &AppHandle, line: &str) {
    let mut parts = line.splitn(3, '\t');
    let (Some(kind), Some(id), Some(body)) = (parts.next(), parts.next(), parts.next()) else { return };
    let host = app.state::<Host>();
    match kind {
        "M" => host.to_page(body.to_string()),
        "S" => {
            if let Some(sender) = host.sync.lock().unwrap().remove(id) {
                let _ = sender.send(body.to_string());
            }
        }
        "N" => native::request(app.clone(), body.to_string()),
        "Q" => app.exit(0),
        _ => {}
    }
}

#[tauri::command]
pub fn host_connect(channel: Channel<String>, host: State<'_, Host>) {
    let mut page = host.page.lock().unwrap();
    for message in page.backlog.drain(..) {
        let _ = channel.send(message);
    }
    page.channel = Some(channel);
}

#[tauri::command]
pub fn host_send(line: String, host: State<'_, Host>) {
    host.send(line);
}
