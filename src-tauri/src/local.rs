//! On-phone AI: downloads a GGUF model and runs the bundled llama.cpp server.

use serde_json::{json, Value};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::ipc::Channel;

pub const URL: &str = "http://127.0.0.1:8089/v1";

struct Model {
    id: &'static str,
    name: &'static str,
    note: &'static str,
    url: &'static str,
    thinking: bool,
}

/// File names are the ids, so models installed by older versions keep working.
const MODELS: &[Model] = &[
    Model {
        id: "coder-0.5b",
        name: "Qwen2.5 Coder 0.5B",
        note: "Fastest. About 0.4 GB. Runs on almost any phone, best for small edits.",
        url: "https://huggingface.co/bartowski/Qwen2.5-Coder-0.5B-Instruct-GGUF/resolve/main/Qwen2.5-Coder-0.5B-Instruct-Q4_K_M.gguf",
        thinking: false,
    },
    Model {
        id: "coder-1.5b",
        name: "Qwen2.5 Coder 1.5B",
        note: "Fast. About 1 GB. Good everyday coding helper.",
        url: "https://huggingface.co/bartowski/Qwen2.5-Coder-1.5B-Instruct-GGUF/resolve/main/Qwen2.5-Coder-1.5B-Instruct-Q4_K_M.gguf",
        thinking: false,
    },
    Model {
        id: "qwen3-1.7b",
        name: "Qwen3 1.7B",
        note: "Fast and thinks before answering. About 1.3 GB.",
        url: "https://huggingface.co/bartowski/Qwen_Qwen3-1.7B-GGUF/resolve/main/Qwen_Qwen3-1.7B-Q4_K_M.gguf",
        thinking: true,
    },
    Model {
        id: "coder-3b",
        name: "Qwen2.5 Coder 3B",
        note: "Smarter code. About 2 GB. Non-commercial licence.",
        url: "https://huggingface.co/bartowski/Qwen2.5-Coder-3B-Instruct-GGUF/resolve/main/Qwen2.5-Coder-3B-Instruct-Q4_K_M.gguf",
        thinking: false,
    },
    Model {
        id: "qwen3-4b",
        name: "Qwen3 4B",
        note: "Strong reasoning. About 2.5 GB. Wants a phone with 6 GB RAM or more.",
        url: "https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/main/Qwen3-4B-Q4_K_M.gguf",
        thinking: true,
    },
    Model {
        id: "qwen35-4b",
        name: "Qwen3.5 4B",
        note: "Newest and smartest here. About 2.7 GB. Wants 6 GB RAM or more.",
        url: "https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/Qwen3.5-4B-Q4_K_M.gguf",
        thinking: true,
    },
];

static SERVER: Mutex<Option<(String, Child)>> = Mutex::new(None);
static CANCEL: AtomicBool = AtomicBool::new(false);
static DOWNLOADING: AtomicBool = AtomicBool::new(false);

fn url_of(id: &str) -> Result<&'static str, String> {
    MODELS.iter().find(|m| m.id == id).map(|m| m.url).ok_or_else(|| "Unknown model".to_string())
}

fn file_of(data: &Path, id: &str) -> PathBuf {
    data.join("models").join(format!("{id}.gguf"))
}

/// The engine sits next to our own library, in the app's native library folder.
fn engine_path() -> Option<PathBuf> {
    let maps = fs::read_to_string("/proc/self/maps").ok()?;
    let line = maps.lines().find(|l| l.ends_with("/libferrocode_lib.so"))?;
    let path = Path::new(&line[line.find('/')?..]).with_file_name("libllamaserver.so");
    path.exists().then_some(path)
}

pub fn status(data: &Path, active: &str) -> Value {
    let models: Vec<Value> = MODELS
        .iter()
        .map(|m| json!({"id": m.id, "name": m.name, "note": m.note, "thinking": m.thinking, "installed": file_of(data, m.id).exists(), "active": m.id == active}))
        .collect();
    json!({"engine": engine_path().is_some(), "models": models})
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("FerroCode")
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}

pub async fn size(id: &str) -> Result<u64, String> {
    let res = client()?.head(url_of(id)?).send().await.and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
    res.headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
        .ok_or_else(|| "Could not read the file size".to_string())
}

pub fn thinking(id: &str) -> bool {
    MODELS.iter().any(|m| m.id == id && m.thinking)
}

pub fn cancel() {
    CANCEL.store(true, Ordering::SeqCst);
}

pub async fn download(data: &Path, id: &str, progress: Channel<(u64, u64)>) -> Result<(), String> {
    if DOWNLOADING.swap(true, Ordering::SeqCst) {
        return Err("A download is already running".into());
    }
    let result = fetch(data, id, progress).await;
    DOWNLOADING.store(false, Ordering::SeqCst);
    result
}

/// Resumes from a `.part` file if an earlier download was interrupted.
async fn fetch(data: &Path, id: &str, progress: Channel<(u64, u64)>) -> Result<(), String> {
    CANCEL.store(false, Ordering::SeqCst);
    let total = size(id).await?;
    let target = file_of(data, id);
    let part = target.with_extension("part");
    fs::create_dir_all(data.join("models")).map_err(|e| e.to_string())?;
    let mut done = fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    if done > total {
        done = 0;
    }
    if done < total {
        let mut req = client()?.get(url_of(id)?);
        if done > 0 {
            req = req.header("Range", format!("bytes={done}-"));
        }
        let mut res = req.send().await.and_then(|r| r.error_for_status()).map_err(|e| e.to_string())?;
        if res.status().as_u16() != 206 {
            done = 0;
        }
        let mut file = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .append(done > 0)
            .truncate(done == 0)
            .open(&part)
            .map_err(|e| e.to_string())?;
        let mut reported = 0;
        while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
            if CANCEL.load(Ordering::SeqCst) {
                return Err("Download paused. Tap Install to continue.".into());
            }
            file.write_all(&chunk).map_err(|e| e.to_string())?;
            done += chunk.len() as u64;
            if done - reported > 2_000_000 {
                reported = done;
                let _ = progress.send((done, total));
            }
        }
    }
    if done != total {
        return Err("Download was cut off. Tap Install to continue.".into());
    }
    fs::rename(part, target).map_err(|e| e.to_string())
}

pub fn remove(data: &Path, id: &str) -> Result<(), String> {
    url_of(id)?;
    stop();
    let target = file_of(data, id);
    let _ = fs::remove_file(target.with_extension("part"));
    fs::remove_file(target).map_err(|e| e.to_string())
}

pub fn stop() {
    if let Ok(mut server) = SERVER.lock() {
        if let Some((_, mut child)) = server.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// Starts the server for `id` if needed and waits until the model is loaded.
pub async fn ensure(data: &Path, id: &str) -> Result<(), String> {
    url_of(id)?;
    let engine = engine_path().ok_or("This build has no AI engine. Check the engine step in the GitHub build log.")?;
    let log = data.join("engine.log");
    let running = {
        let mut server = SERVER.lock().map_err(|e| e.to_string())?;
        let alive = match server.as_mut() {
            Some((m, c)) => m.as_str() == id && matches!(c.try_wait(), Ok(None)),
            None => false,
        };
        alive
    };
    if !running {
        stop();
        let model = file_of(data, id);
        if !model.exists() {
            return Err("Install the model first".into());
        }
        let out = fs::File::create(&log).map_err(|e| e.to_string())?;
        let child = Command::new(engine)
            .arg("-m")
            .arg(model)
            .args(["--host", "127.0.0.1", "--port", "8089", "--ctx-size", "6144", "--parallel", "1"])
            .stdout(Stdio::null())
            .stderr(out)
            .spawn()
            .map_err(|e| format!("Could not start the AI engine: {e}"))?;
        *SERVER.lock().map_err(|e| e.to_string())? = Some((id.to_string(), child));
    }
    let client = client()?;
    for _ in 0..240 {
        if let Ok(res) = client.get("http://127.0.0.1:8089/health").send().await {
            if res.status().is_success() {
                return Ok(());
            }
        }
        let exited = {
            let mut server = SERVER.lock().map_err(|e| e.to_string())?;
            let gone = match server.as_mut() {
                Some((_, c)) => !matches!(c.try_wait(), Ok(None)),
                None => true,
            };
            gone
        };
        if exited {
            let text = fs::read_to_string(&log).unwrap_or_default();
            let tail: Vec<&str> = text.lines().rev().take(4).collect();
            return Err(format!("The AI engine stopped (the phone may be out of memory). {}", tail.join(" | ")));
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Err("The model took too long to load".into())
}
