//! Processus qui exécute main.js, et relais des messages avec la page. En local : Node sur ce PC.
//! Pour un workspace distant : « ssh <hôte> robotconsole-server attach <dossier> », même protocole.

use crate::{native, remote::Remote};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, Sender},
        Arc, Mutex,
    },
    thread,
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, Manager, State};

pub const PLATFORM: &str = if cfg!(windows) { "win32" } else if cfg!(target_os = "macos") { "darwin" } else { "linux" };

#[derive(Default)]
struct Page {
    channel: Option<Channel<String>>,
    backlog: Vec<String>,
}

/// Un processus qui parle le protocole ligne par ligne.
pub struct Link {
    pub input: Sender<String>,
    pub output: Receiver<String>,
    pub errors: Arc<Mutex<String>>,
    pub child: Child,
}

pub fn spawn(mut command: Command) -> std::io::Result<Link> {
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn()?;
    let mut stdin = child.stdin.take().expect("stdin");
    let stdout = child.stdout.take().expect("stdout");
    let stderr = child.stderr.take().expect("stderr");
    let (input, lines) = mpsc::channel::<String>();
    // Écriture sur un fil dédié : l'ordre est conservé sans jamais bloquer la fenêtre.
    thread::spawn(move || {
        for line in lines {
            if stdin.write_all(line.as_bytes()).and_then(|()| stdin.write_all(b"\n")).is_err() {
                break;
            }
        }
    });
    let (sender, output) = mpsc::channel::<String>();
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            if sender.send(line).is_err() {
                break;
            }
        }
    });
    let errors = Arc::new(Mutex::new(String::new()));
    let collected = errors.clone();
    thread::spawn(move || {
        for line in BufReader::new(stderr).lines() {
            let Ok(line) = line else { break };
            eprintln!("{line}");
            let mut text = collected.lock().unwrap();
            if text.len() < 4000 {
                text.push_str(&line);
                text.push('\n');
            }
        }
    });
    Ok(Link { input, output, errors, child })
}

fn node(root: &Path, script: &str) -> Command {
    let node = std::env::var_os("ROBOTCONSOLE_NODE").unwrap_or_else(|| "node".into());
    let mut command = Command::new(node);
    command.arg(root.join(script)).current_dir(root);
    command
}

pub struct Host {
    input: Mutex<Sender<String>>,
    voice: Option<Sender<String>>,
    page: Mutex<Page>,
    sync: Mutex<HashMap<String, Sender<String>>>,
    pub remote: Option<Remote>,
    platform: Mutex<String>,
    connected: AtomicBool,
    pub closing: AtomicBool,
}

impl Host {
    pub fn start(app: AppHandle, root: &Path, remote: Option<Remote>) -> Result<Host, String> {
        let fail = |e: std::io::Error| e.to_string();
        let mut platform = PLATFORM.to_string();
        let mut voice = None;
        let link = match &remote {
            None => spawn(node(root, "tauri/host/host.js")).map_err(fail)?,
            Some(remote) => {
                let (link, server) = remote.connect()?;
                platform = server;
                let mut helper = spawn(node(root, "tauri/host/voice.js")).map_err(fail)?;
                voice = Some(helper.input.clone());
                let app = app.clone();
                thread::spawn(move || {
                    for line in helper.output.iter() {
                        receive(&app, &line);
                    }
                    let _ = helper.child.wait();
                });
                link
            }
        };
        let input = link.input.clone();
        pump(app, link);
        Ok(Host {
            input: Mutex::new(input),
            voice,
            page: Mutex::default(),
            sync: Mutex::default(),
            remote,
            platform: Mutex::new(platform),
            connected: AtomicBool::new(true),
            closing: AtomicBool::new(false),
        })
    }

    pub fn send(&self, line: String) {
        let _ = self.input.lock().unwrap().send(line);
    }

    /// Système de la machine qui exécute main.js (chemins, raccourcis).
    pub fn platform(&self) -> String {
        self.platform.lock().unwrap().clone()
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

    /// Prévient la page que la fenêtre se ferme ; faux s'il n'y a personne pour enregistrer l'état.
    pub fn close(&self) -> bool {
        self.closing.store(true, Ordering::SeqCst);
        if !self.connected.load(Ordering::SeqCst) {
            return false;
        }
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

fn pump(app: AppHandle, mut link: Link) {
    thread::spawn(move || {
        for line in link.output.iter() {
            receive(&app, &line);
        }
        let status = link.child.wait();
        eprintln!("[host] arrêté : {status:?}");
        let host = app.state::<Host>();
        if host.remote.is_none() {
            app.exit(if status.is_ok_and(|s| s.success()) { 0 } else { 1 });
        } else if host.closing.load(Ordering::SeqCst) {
            app.exit(0);
        } else {
            reconnect(&app);
        }
    });
}

/// Connexion au serveur perdue : on réessaie, puis la page est rechargée pour reprendre l'état.
fn reconnect(app: &AppHandle) {
    let host = app.state::<Host>();
    let Some(remote) = host.remote.as_ref() else { return };
    host.connected.store(false, Ordering::SeqCst);
    host.sync.lock().unwrap().clear();
    host.to_page(r#"{"type":"disconnected"}"#.into());
    let mut delay = 2;
    loop {
        thread::sleep(Duration::from_secs(delay));
        if host.closing.load(Ordering::SeqCst) {
            return app.exit(0);
        }
        match remote.connect() {
            Ok((link, platform)) => {
                {
                    let mut page = host.page.lock().unwrap();
                    page.channel = None;
                    page.backlog.clear();
                }
                *host.input.lock().unwrap() = link.input.clone();
                *host.platform.lock().unwrap() = platform;
                host.connected.store(true, Ordering::SeqCst);
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.eval("location.reload()");
                }
                return pump(app.clone(), link);
            }
            Err(error) => {
                eprintln!("[remote] {error}");
                delay = (delay * 2).min(15);
            }
        }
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
        // Battement de cœur du serveur : sans réponse, il reprend la main.
        "P" => host.send(r#"{"type":"pong"}"#.into()),
        // Le serveur retire la main à ce PC.
        "X" => {
            host.closing.store(true, Ordering::SeqCst);
            let (app, text) = (app.clone(), body.to_string());
            thread::spawn(move || {
                rfd::MessageDialog::new().set_title("RobotConsole").set_description(text).show();
                app.exit(0);
            });
        }
        "Q" => {
            host.closing.store(true, Ordering::SeqCst);
            app.exit(0)
        }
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

#[tauri::command]
pub fn local_send(line: String, host: State<'_, Host>) {
    if let Some(voice) = &host.voice {
        let _ = voice.send(line);
    }
}
