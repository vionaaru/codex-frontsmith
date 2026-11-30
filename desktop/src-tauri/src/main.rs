#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader};
use std::os::windows::process::CommandExt;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

struct Office(Mutex<Option<Child>>);

fn main() {
    tauri::Builder::default()
        .manage(Office(Mutex::new(None)))
        .setup(|app| {
            let directory = app.path().resource_dir()?.join("office");
            let mut child = Command::new(directory.join("node.exe"))
                .arg("desktop/launch.mjs").current_dir(&directory)
                .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
                .creation_flags(0x08000000).spawn()?;
            let mut address = String::new();
            let output = child.stdout.take().ok_or("Нет канала запуска")?;
            BufReader::new(output).read_line(&mut address)?;
            let url = url::Url::parse(address.trim())?;
            if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") {
                child.kill()?;
                return Err("Сервер не вернул локальный адрес".into());
            }
            *app.state::<Office>().0.lock().unwrap() = Some(child);
            WebviewWindowBuilder::new(app, "office", WebviewUrl::External(url))
                .title("Цифровой офис · Frontsmith").inner_size(1320.0, 860.0)
                .min_inner_size(360.0, 480.0).build()?;
            Ok(())
        })
        .build(tauri::generate_context!()).expect("Frontsmith")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(mut child) = app.state::<Office>().0.lock().unwrap().take() {
                    // EOF lets the Node supervisor shut down CRM, Privacy and Codex in order.
                    drop(child.stdin.take());
                    let _ = child.wait();
                }
            }
        });
}

