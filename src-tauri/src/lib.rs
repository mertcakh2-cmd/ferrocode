mod apk;
mod engine;
mod local;
mod ext;
mod runner;

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{ipc::Channel, AppHandle, Manager};

/// Bumped by `ai_stop` to cancel the running reply.
static GENERATION: AtomicU64 = AtomicU64::new(0);

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn workspace(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = data_dir(app)?.join("workspace");
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        engine::write(&dir, "main.rs", "fn main() {\n    let name = \"FerroCode\";\n    println!(\"Hello from {name}!\");\n}\n")?;
        engine::write(&dir, "README.md", "# Welcome to FerroCode\n\nOpen the AI tab and add your API key in Settings.\n")?;
    }
    Ok(dir)
}

#[tauri::command]
async fn list_tree(app: AppHandle) -> Result<Vec<(String, bool)>, String> {
    Ok(engine::walk(&workspace(&app)?))
}

#[tauri::command]
async fn read_file(app: AppHandle, path: String) -> Result<String, String> {
    engine::read(&workspace(&app)?, &path)
}

#[tauri::command]
async fn write_file(app: AppHandle, path: String, text: String) -> Result<(), String> {
    engine::write(&workspace(&app)?, &path, &text)
}

#[tauri::command]
async fn create_entry(app: AppHandle, path: String, dir: bool) -> Result<(), String> {
    let root = workspace(&app)?;
    let p = engine::safe_path(&root, &path)?;
    if p.exists() {
        return Err("Already exists".into());
    }
    if dir {
        fs::create_dir_all(p).map_err(|e| e.to_string())
    } else {
        engine::write(&root, &path, "")
    }
}

#[tauri::command]
async fn rename_entry(app: AppHandle, from: String, to: String) -> Result<(), String> {
    let root = workspace(&app)?;
    let a = engine::safe_path(&root, &from)?;
    let b = engine::safe_path(&root, &to)?;
    if b.exists() {
        return Err("Target already exists".into());
    }
    fs::rename(a, b).map_err(|e| e.to_string())
}

#[tauri::command]
async fn delete_entry(app: AppHandle, path: String) -> Result<(), String> {
    let p = engine::safe_path(&workspace(&app)?, &path)?;
    if p.is_dir() {
        fs::remove_dir_all(p).map_err(|e| e.to_string())
    } else {
        fs::remove_file(p).map_err(|e| e.to_string())
    }
}

#[tauri::command]
async fn search(app: AppHandle, query: String) -> Result<Vec<(String, usize, String)>, String> {
    Ok(engine::search(&workspace(&app)?, &query))
}

#[tauri::command]
async fn highlight(code: String, ext: String) -> Result<String, String> {
    Ok(engine::highlight(&code, &ext))
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
struct Settings {
    provider: String,
    base_url: String,
    model: String,
    api_key: String,
    local_model: String,
    github_token: String,
}

fn load_settings(app: &AppHandle) -> Settings {
    data_dir(app)
        .ok()
        .and_then(|d| fs::read_to_string(d.join("settings.json")).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

/// The stored key is never sent back to the web view.
#[tauri::command]
async fn get_settings(app: AppHandle) -> Result<serde_json::Value, String> {
    let s = load_settings(&app);
    Ok(serde_json::json!({
        "provider": s.provider, "base_url": s.base_url, "model": s.model,
        "has_key": !s.api_key.is_empty()
    }))
}

#[tauri::command]
async fn set_settings(app: AppHandle, provider: String, base_url: String, model: String, api_key: String) -> Result<(), String> {
    let mut s = load_settings(&app);
    // A saved key belongs to one server; don't carry it over to another.
    if s.base_url != base_url || s.provider != provider {
        s.api_key.clear();
    }
    s.provider = provider;
    s.base_url = base_url;
    s.model = model;
    if !api_key.is_empty() {
        s.api_key = api_key;
    }
    s.local_model.clear();
    local::stop();
    store_settings(&app, &s)
}

fn store_settings(app: &AppHandle, s: &Settings) -> Result<(), String> {
    let dir = data_dir(app)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string(s).map_err(|e| e.to_string())?;
    fs::write(dir.join("settings.json"), json).map_err(|e| e.to_string())
}

#[derive(Serialize, Deserialize)]
struct Message {
    role: String,
    content: String,
}

#[tauri::command]
fn ai_stop() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
}

#[tauri::command]
async fn ai_chat(app: AppHandle, messages: Vec<Message>, context: String, on_event: Channel<String>) -> Result<(), String> {
    let mut s = load_settings(&app);
    let (mut messages, mut context) = (messages, context);
    if !s.local_model.is_empty() {
        local::ensure(&data_dir(&app)?, &s.local_model).await?;
        s.provider = "openai".into();
        s.base_url = local::URL.into();
        s.model = "local".into();
        s.api_key.clear();
        // Small models have a small memory: send less.
        context = context.chars().take(12000).collect();
        messages.drain(..messages.len().saturating_sub(3));
    }
    let anthropic = s.provider != "openai";
    let base = if !s.base_url.trim().is_empty() {
        s.base_url.trim().trim_end_matches('/').to_string()
    } else if anthropic {
        "https://api.anthropic.com/v1".into()
    } else {
        "https://api.openai.com/v1".into()
    };
    let url = reqwest::Url::parse(&base).map_err(|e| format!("Bad base URL: {e}"))?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1"));
    if url.scheme() != "https" && !local {
        return Err("Base URL must use https (http is allowed for localhost only)".into());
    }
    if s.api_key.is_empty() && !local {
        return Err("Add your API key in Settings first".into());
    }
    let model = match s.model.trim() {
        "" if anthropic => "claude-sonnet-5-5".to_string(),
        "" => return Err("Set a model name in Settings".into()),
        m => m.to_string(),
    };
    let mut system = String::from("You are a coding assistant inside a mobile code editor. Be concise. Put code in fenced blocks. When asked to change the open file, return the whole updated file in one block.");
    if !context.is_empty() {
        system.push_str("\n\n");
        system.push_str(&context);
    }

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let req = if anthropic {
        client
            .post(format!("{base}/messages"))
            .header("x-api-key", &s.api_key)
            .header("anthropic-version", "2023-06-01")
            .json(&serde_json::json!({"model": model, "max_tokens": 16000, "system": system, "messages": messages, "stream": true}))
    } else {
        let mut all = vec![Message { role: "system".into(), content: system }];
        all.extend(messages);
        let r = client
            .post(format!("{base}/chat/completions"))
            .json(&serde_json::json!({"model": model, "messages": all, "stream": true}));
        if s.api_key.is_empty() { r } else { r.bearer_auth(&s.api_key) }
    };

    let generation = GENERATION.load(Ordering::SeqCst);
    let mut res = req.send().await.map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        let status = res.status();
        let body = res.text().await.unwrap_or_default();
        return Err(format!("{status}: {}", body.chars().take(400).collect::<String>()));
    }
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
        if GENERATION.load(Ordering::SeqCst) != generation {
            break;
        }
        buf.extend_from_slice(&chunk);
        while let Some(end) = buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = buf.drain(..=end).collect();
            let line = String::from_utf8_lossy(&line);
            let Some(data) = line.trim().strip_prefix("data:") else { continue };
            let Ok(v) = serde_json::from_str::<serde_json::Value>(data.trim()) else { continue };
            if let Some(err) = v.pointer("/error/message").and_then(|e| e.as_str()) {
                return Err(err.to_string());
            }
            let delta = if anthropic {
                v.pointer("/delta/text")
            } else {
                v.pointer("/choices/0/delta/content")
            };
            if let Some(t) = delta.and_then(|d| d.as_str()) {
                on_event.send(t.to_string()).map_err(|e| e.to_string())?;
            }
        }
    }
    Ok(())
}

#[tauri::command]
async fn run_code(app: AppHandle, path: String, stdin: String) -> Result<serde_json::Value, String> {
    runner::run(&workspace(&app)?, &path, stdin).await
}

#[tauri::command]
async fn ext_search(query: String, category: String, offset: u32) -> Result<serde_json::Value, String> {
    ext::search(&query, &category, offset).await
}

#[tauri::command]
async fn ext_install(app: AppHandle, namespace: String, name: String, url: String) -> Result<serde_json::Value, String> {
    ext::install(&data_dir(&app)?.join("extensions"), &namespace, &name, &url).await
}

#[tauri::command]
async fn ext_list(app: AppHandle) -> Result<Vec<serde_json::Value>, String> {
    Ok(ext::installed(&data_dir(&app)?.join("extensions")))
}

#[tauri::command]
async fn ext_remove(app: AppHandle, id: String) -> Result<(), String> {
    ext::remove(&data_dir(&app)?.join("extensions"), &id)
}

#[tauri::command]
async fn local_status(app: AppHandle) -> Result<serde_json::Value, String> {
    Ok(local::status(&data_dir(&app)?, &load_settings(&app).local_model))
}

#[tauri::command]
async fn model_size(id: String) -> Result<u64, String> {
    local::size(&id).await
}

#[tauri::command]
async fn model_download(app: AppHandle, id: String, on_progress: Channel<(u64, u64)>) -> Result<(), String> {
    local::download(&data_dir(&app)?, &id, on_progress).await
}

#[tauri::command]
fn model_cancel() {
    local::cancel();
}

#[tauri::command]
async fn model_use(app: AppHandle, id: String) -> Result<(), String> {
    let mut s = load_settings(&app);
    if id.is_empty() {
        local::stop();
    }
    s.local_model = id;
    store_settings(&app, &s)
}

#[tauri::command]
async fn model_remove(app: AppHandle, id: String) -> Result<(), String> {
    local::remove(&data_dir(&app)?, &id)?;
    let mut s = load_settings(&app);
    if s.local_model == id {
        s.local_model.clear();
    }
    store_settings(&app, &s)
}

#[tauri::command]
async fn apk_build(app: AppHandle, folder: String, token: String) -> Result<serde_json::Value, String> {
    let mut s = load_settings(&app);
    if !token.is_empty() {
        s.github_token = token;
        store_settings(&app, &s)?;
    }
    apk::build(&workspace(&app)?, &folder, &s.github_token).await
}

#[tauri::command]
async fn apk_state(app: AppHandle, repo: String, sha: String) -> Result<serde_json::Value, String> {
    apk::state(&repo, &sha, &load_settings(&app).github_token).await
}

/// HTML printed by a program, shown through the preview protocol.
static OUTPUT_PAGE: Mutex<String> = Mutex::new(String::new());

#[tauri::command]
fn set_output_page(html: String) -> Result<(), String> {
    *OUTPUT_PAGE.lock().map_err(|e| e.to_string())? = html;
    Ok(())
}

/// Serves workspace files to the sandboxed preview frame. No network access from there.
fn preview(app: &AppHandle, path: &str) -> tauri::http::Response<Vec<u8>> {
    let path = engine::percent_decode(path.trim_start_matches('/'));
    let body = if path == "__output" {
        OUTPUT_PAGE.lock().ok().map(|p| p.clone())
    } else {
        workspace(app).ok().and_then(|root| engine::read(&root, &path).ok())
    };
    let kind = match path.rsplit('.').next().unwrap_or("") {
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        "svg" => "image/svg+xml",
        "json" => "application/json",
        "html" | "htm" | "__output" => "text/html",
        _ => "text/plain",
    };
    tauri::http::Response::builder()
        .status(if body.is_some() { 200 } else { 404 })
        .header("Content-Type", format!("{kind}; charset=utf-8"))
        .header("Access-Control-Allow-Origin", "*")
        .header("Content-Security-Policy", "default-src http://preview.localhost preview: 'unsafe-inline' 'unsafe-eval' data: blob:")
        .body(body.unwrap_or_else(|| "Not found".into()).into_bytes())
        .unwrap_or_default()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .register_uri_scheme_protocol("preview", |ctx, req| preview(ctx.app_handle(), req.uri().path()))
        .invoke_handler(tauri::generate_handler![
            list_tree, read_file, write_file, create_entry, rename_entry, delete_entry,
            search, highlight, get_settings, set_settings, ai_chat, ai_stop,
            run_code, ext_search, ext_install, ext_list, ext_remove,
            local_status, model_size, model_download, model_cancel, model_use, model_remove,
            apk_build, apk_state, set_output_page
        ])
        .run(tauri::generate_context!())
        .expect("failed to start FerroCode");
}
