//! Compiles and runs one file on the public Wandbox service.

use crate::engine;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;

/// Optional `ferro.yml` in the workspace root.
#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct Config {
    run: std::collections::HashMap<String, RunConfig>,
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct RunConfig {
    compiler: String,
    flags: Vec<String>,
    stdin: String,
}

pub async fn run(root: &Path, path: &str, stdin: String) -> Result<Value, String> {
    let code = engine::read(root, path)?;
    let ext = path.rsplit('.').next().unwrap_or("").to_lowercase();
    let language = engine::run_language(&ext).ok_or_else(|| format!(".{ext} files can't be run"))?;
    let mut config = match std::fs::read_to_string(root.join("ferro.yml")) {
        Ok(text) => serde_yaml::from_str::<Config>(&text).map_err(|e| format!("ferro.yml: {e}"))?,
        Err(_) => Config::default(),
    };
    let cfg = config.run.remove(&ext).unwrap_or_default();

    let client = reqwest::Client::builder()
        .user_agent("FerroCode")
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let compiler = if cfg.compiler.is_empty() {
        let list: Vec<Value> = client
            .get("https://wandbox.org/api/list.json")
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| e.to_string())?
            .json()
            .await
            .map_err(|e| e.to_string())?;
        let names: Vec<&str> = list
            .iter()
            .filter(|c| c["language"].as_str() == Some(language))
            .filter_map(|c| c["name"].as_str())
            .collect();
        // Prefer a released compiler over a nightly "head" build.
        names
            .iter()
            .find(|n| !n.contains("head"))
            .or_else(|| names.first())
            .ok_or_else(|| format!("No {language} compiler is available right now"))?
            .to_string()
    } else {
        cfg.compiler
    };

    // Wandbox saves Java as prog.java, so a public class name would not match.
    let code = if ext == "java" { code.replace("public class ", "class ") } else { code };
    let stdin = if stdin.is_empty() { cfg.stdin } else { stdin };
    let res = client
        .post("https://wandbox.org/api/compile.json")
        .json(&json!({
            "compiler": compiler,
            "code": code,
            "stdin": stdin,
            "compiler-option-raw": cfg.flags.join("\n"),
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("Run service answered {}", res.status()));
    }
    let mut out: Value = res.json().await.map_err(|e| e.to_string())?;
    out["compiler"] = json!(compiler);
    Ok(out)
}
