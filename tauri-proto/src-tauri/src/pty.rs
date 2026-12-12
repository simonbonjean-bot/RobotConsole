use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::{
    collections::HashMap,
    io::{Read, Write},
    sync::{
        atomic::{AtomicU32, Ordering},
        Mutex,
    },
    thread,
};
use tauri::{ipc::Channel, State};

struct Terminal {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Default)]
pub struct Terminals {
    next: AtomicU32,
    open: Mutex<HashMap<u32, Terminal>>,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.max(2), rows: rows.max(2), pixel_width: 0, pixel_height: 0 }
}

/// Retire et renvoie le texte complet ; garde un caractère UTF-8 coupé en deux pour la lecture suivante.
fn take_text(pending: &mut Vec<u8>) -> String {
    let mut end = pending.len();
    if let Err(error) = std::str::from_utf8(pending) {
        if error.error_len().is_none() {
            end = error.valid_up_to();
        }
    }
    let text = String::from_utf8_lossy(&pending[..end]).into_owned();
    pending.drain(..end);
    text
}

#[tauri::command]
pub fn pty_spawn(cols: u16, rows: u16, output: Channel<String>, state: State<'_, Terminals>) -> Result<u32, String> {
    let pair = native_pty_system().openpty(size(cols, rows)).map_err(|e| e.to_string())?;
    let shell = if cfg!(windows) { "powershell.exe".into() } else { std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into()) };
    let mut command = CommandBuilder::new(shell);
    command.env("TERM", "xterm-256color");
    if let Ok(cwd) = std::env::current_dir() {
        command.cwd(cwd);
    }
    let mut child = pair.slave.spawn_command(command).map_err(|e| e.to_string())?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let id = state.next.fetch_add(1, Ordering::Relaxed) + 1;
    let killer = child.clone_killer();
    state.open.lock().unwrap().insert(id, Terminal { master: pair.master, writer, killer });
    thread::spawn(move || {
        let mut buffer = [0u8; 16 * 1024];
        let mut pending = Vec::new();
        while let Ok(read) = reader.read(&mut buffer) {
            if read == 0 {
                break;
            }
            pending.extend_from_slice(&buffer[..read]);
            let text = take_text(&mut pending);
            if !text.is_empty() && output.send(text).is_err() {
                break;
            }
        }
    });
    thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(id)
}

#[tauri::command]
pub fn pty_write(id: u32, data: String, state: State<'_, Terminals>) -> Result<(), String> {
    let mut open = state.open.lock().unwrap();
    let terminal = open.get_mut(&id).ok_or("terminal fermé")?;
    terminal.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_resize(id: u32, cols: u16, rows: u16, state: State<'_, Terminals>) -> Result<(), String> {
    let open = state.open.lock().unwrap();
    let terminal = open.get(&id).ok_or("terminal fermé")?;
    terminal.master.resize(size(cols, rows)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_kill(id: u32, state: State<'_, Terminals>) {
    if let Some(mut terminal) = state.open.lock().unwrap().remove(&id) {
        let _ = terminal.killer.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::take_text;

    #[test]
    fn keeps_split_characters_for_the_next_read() {
        let bytes = "é€".as_bytes();
        let mut pending = bytes[..3].to_vec();
        assert_eq!(take_text(&mut pending), "é");
        pending.extend_from_slice(&bytes[3..]);
        assert_eq!(take_text(&mut pending), "€");
        assert!(pending.is_empty());
    }

    #[test]
    fn invalid_bytes_do_not_block_the_stream() {
        let mut pending = vec![b'a', 0xff, b'b'];
        assert_eq!(take_text(&mut pending), "a\u{fffd}b");
        assert!(pending.is_empty());
    }
}
