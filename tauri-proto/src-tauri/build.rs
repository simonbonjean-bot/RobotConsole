use std::{fs, path::Path};

fn main() {
    // Le prototype réutilise xterm.js déjà installé par l'application actuelle.
    let modules = Path::new("../../node_modules/@xterm");
    let vendor = Path::new("../ui/vendor");
    fs::create_dir_all(vendor).expect("dossier vendor");
    for file in ["xterm/lib/xterm.js", "xterm/css/xterm.css", "addon-fit/lib/addon-fit.js"] {
        let source = modules.join(file);
        println!("cargo:rerun-if-changed={}", source.display());
        fs::copy(&source, vendor.join(source.file_name().unwrap())).expect("copie de xterm.js (npm install à la racine)");
    }
    tauri_build::build()
}
