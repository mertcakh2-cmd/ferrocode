//! Declarative VS Code extensions (themes and snippets) from Open VSX.
//! Extension code is never executed.

use crate::engine::{plain_snippet, strip_jsonc};
use serde_json::{json, Map, Value};
use std::io::{Cursor, Read};
use std::path::Path;
use std::time::Duration;
use zip::ZipArchive;

type Archive = ZipArchive<Cursor<Vec<u8>>>;

const MAX_VSIX: usize = 30 * 1024 * 1024;
const MAX_ENTRY: u64 = 2 * 1024 * 1024;

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("FerroCode")
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())
}

async fn get(url: reqwest::Url) -> Result<reqwest::Response, String> {
    client()?
        .get(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| e.to_string())
}

pub async fn search(query: &str, category: &str, offset: u32) -> Result<Value, String> {
    let mut url = reqwest::Url::parse("https://open-vsx.org/api/-/search").map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("query", query)
        .append_pair("size", "30")
        .append_pair("sortBy", "downloadCount")
        .append_pair("sortOrder", "desc");
    url.query_pairs_mut().append_pair("offset", &offset.to_string());
    if !category.is_empty() {
        url.query_pairs_mut().append_pair("category", category);
    }
    get(url).await?.json().await.map_err(|e| e.to_string())
}

fn valid(part: &str) -> bool {
    !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)) && !part.starts_with('.')
}

/// Resolves `rel` against a directory inside the archive.
fn join(base: &str, rel: &str) -> String {
    let mut parts: Vec<&str> = base.split('/').filter(|p| !p.is_empty()).collect();
    for p in rel.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(p),
        }
    }
    parts.join("/")
}

fn read_json(zip: &mut Archive, name: &str) -> Result<Value, String> {
    let file = zip.by_name(name).map_err(|e| format!("{name}: {e}"))?;
    let mut text = String::new();
    file.take(MAX_ENTRY).read_to_string(&mut text).map_err(|e| e.to_string())?;
    serde_json::from_str(&strip_jsonc(&text)).map_err(|e| format!("{name}: {e}"))
}

fn is_color(s: &str) -> bool {
    s.starts_with('#') && matches!(s.len(), 4 | 7 | 9) && s[1..].chars().all(|c| c.is_ascii_hexdigit())
}

/// Reads a theme, following its `include` chain.
fn theme(zip: &mut Archive, path: &str, depth: u8, colors: &mut Map<String, Value>, tokens: &mut Vec<Value>) -> Result<(), String> {
    let v = read_json(zip, path)?;
    if let Some(inc) = v["include"].as_str() {
        if depth < 4 {
            let dir = path.rsplit_once('/').map_or("", |x| x.0);
            theme(zip, &join(dir, inc), depth + 1, colors, tokens)?;
        }
    }
    if let Some(c) = v["colors"].as_object() {
        colors.extend(c.clone());
    }
    if let Some(t) = v["tokenColors"].as_array() {
        tokens.extend(t.iter().cloned());
    }
    Ok(())
}

/// Maps a theme's colors onto the CSS variables the editor uses.
fn palette(colors: &Map<String, Value>, tokens: &[Value]) -> Map<String, Value> {
    let mut out = Map::new();
    let ui = [
        ("--bg", "editor.background"),
        ("--fg", "editor.foreground"),
        ("--panel", "sideBar.background"),
        ("--accent", "statusBar.background"),
        ("--dim", "editorLineNumber.foreground"),
        ("--field", "input.background"),
    ];
    for (var, key) in ui {
        if let Some(c) = colors.get(key).and_then(Value::as_str).filter(|c| is_color(c)) {
            out.insert(var.into(), json!(c));
        }
    }
    let syntax = [
        ("--kw", "keyword"),
        ("--str", "string"),
        ("--com", "comment"),
        ("--num", "constant.numeric"),
        ("--fun", "entity.name.function"),
        ("--typ", "entity.name.type"),
        ("--prop", "variable"),
    ];
    for (var, want) in syntax {
        // The most specific matching scope wins; later rules override earlier ones.
        let mut best: (usize, Option<&str>) = (0, None);
        for t in tokens {
            let Some(fg) = t["settings"]["foreground"].as_str().filter(|c| is_color(c)) else { continue };
            let scopes: Vec<&str> = match &t["scope"] {
                Value::String(s) => s.split(',').map(str::trim).collect(),
                Value::Array(a) => a.iter().filter_map(Value::as_str).collect(),
                _ => continue,
            };
            for s in scopes {
                let matches = want == s || want.starts_with(&format!("{s}."));
                if matches && s.len() >= best.0 {
                    best = (s.len(), Some(fg));
                }
            }
        }
        if let Some(c) = best.1 {
            out.insert(var.into(), json!(c));
        }
    }
    out
}

fn parse(bytes: Vec<u8>, id: &str) -> Result<Value, String> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(|e| e.to_string())?;
    let pkg = read_json(&mut zip, "extension/package.json")?;
    let mut themes = Vec::new();
    for t in pkg["contributes"]["themes"].as_array().into_iter().flatten().take(40) {
        let Some(path) = t["path"].as_str() else { continue };
        let (mut colors, mut tokens) = (Map::new(), Vec::new());
        // Older .tmTheme (XML) themes fail to parse and are skipped.
        if theme(&mut zip, &join("extension", path), 0, &mut colors, &mut tokens).is_err() {
            continue;
        }
        let label = t["label"].as_str().unwrap_or(id);
        let light = t["uiTheme"].as_str() == Some("vs");
        themes.push(json!({"label": label, "light": light, "vars": palette(&colors, &tokens)}));
    }
    let mut snippets = Vec::new();
    for s in pkg["contributes"]["snippets"].as_array().into_iter().flatten().take(60) {
        let (Some(lang), Some(path)) = (s["language"].as_str(), s["path"].as_str()) else { continue };
        let Ok(file) = read_json(&mut zip, &join("extension", path)) else { continue };
        for (name, item) in file.as_object().into_iter().flatten() {
            let text = |v: &Value| match v {
                Value::String(s) => Some(s.clone()),
                Value::Array(a) => Some(a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n")),
                _ => None,
            };
            let Some(body) = text(&item["body"]) else { continue };
            let prefix = match &item["prefix"] {
                Value::Array(a) => a.first().and_then(Value::as_str).map(str::to_string),
                v => text(v),
            };
            snippets.push(json!({
                "lang": lang, "name": name, "prefix": prefix.unwrap_or_else(|| name.clone()),
                "body": plain_snippet(&body).replace('\t', "    ")
            }));
            if snippets.len() >= 1500 {
                break;
            }
        }
    }
    if themes.is_empty() && snippets.is_empty() {
        return Err("This extension has no themes or snippets. Extensions that run code are not supported.".into());
    }
    Ok(json!({"id": id, "themes": themes, "snippets": snippets}))
}

pub async fn install(dir: &Path, namespace: &str, name: &str, url: &str) -> Result<Value, String> {
    if !valid(namespace) || !valid(name) {
        return Err("Bad extension id".into());
    }
    let url = reqwest::Url::parse(url).map_err(|e| e.to_string())?;
    if url.scheme() != "https" || url.host_str() != Some("open-vsx.org") {
        return Err("Downloads are only allowed from open-vsx.org".into());
    }
    let mut res = get(url).await?;
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_VSIX {
            return Err("Extension is larger than 30 MB".into());
        }
    }
    let id = format!("{namespace}.{name}");
    let parsed = parse(bytes, &id)?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(format!("{id}.json")), parsed.to_string()).map_err(|e| e.to_string())?;
    Ok(parsed)
}

pub fn installed(dir: &Path) -> Vec<Value> {
    let Ok(rd) = std::fs::read_dir(dir) else { return Vec::new() };
    rd.flatten()
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .filter_map(|s| serde_json::from_str(&s).ok())
        .collect()
}

pub fn remove(dir: &Path, id: &str) -> Result<(), String> {
    if !valid(id) {
        return Err("Bad extension id".into());
    }
    std::fs::remove_file(dir.join(format!("{id}.json"))).map_err(|e| e.to_string())
}
