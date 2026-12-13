//! Builds an APK on GitHub Actions from a workspace folder.

use crate::engine;
use reqwest::Method;
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;

const MARKER: &str = ".ferrocode-build";

const WORKFLOW: &str = r#"name: APK
on:
  push:
    branches: [main]
permissions:
  contents: write
jobs:
  apk:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with: { distribution: temurin, java-version: "17" }
      - uses: gradle/actions/setup-gradle@v4
        with: { gradle-version: "8.10.2" }
      - run: gradle assembleDebug --no-daemon
      - name: Release
        env:
          GH_TOKEN: ${{ github.token }}
        run: gh release create "build-$GITHUB_RUN_NUMBER" $(find . -name '*.apk') --title "APK $GITHUB_RUN_NUMBER" --notes "Debug build"
"#;

const SETTINGS: &str = r#"pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement { repositories { google(); mavenCentral() } }
rootProject.name = "webapp"
include ':app'
"#;

const APP_GRADLE: &str = r#"plugins { id 'com.android.application' version '8.7.3' }
android {
    namespace 'com.ferrocode.webapp'
    compileSdk 35
    defaultConfig {
        applicationId 'com.ferrocode.@ID@'
        minSdk 24
        targetSdk 34
        versionCode 1
        versionName '1.0'
    }
}
"#;

const MANIFEST: &str = r#"<manifest xmlns:android="http://schemas.android.com/apk/res/android">
  <uses-permission android:name="android.permission.INTERNET"/>
  <application android:label="@NAME@" android:theme="@android:style/Theme.Material.NoActionBar">
    <activity android:name=".MainActivity" android:exported="true" android:configChanges="orientation|screenSize|keyboardHidden">
      <intent-filter>
        <action android:name="android.intent.action.MAIN"/>
        <category android:name="android.intent.category.LAUNCHER"/>
      </intent-filter>
    </activity>
  </application>
</manifest>
"#;

const ACTIVITY: &str = r#"package com.ferrocode.webapp;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.WebView;
import android.webkit.WebViewClient;

public class MainActivity extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        WebView web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.setWebViewClient(new WebViewClient());
        web.loadUrl("file:///android_asset/www/index.html");
        setContentView(web);
    }
}
"#;

struct Github {
    client: reqwest::Client,
    token: String,
}

impl Github {
    fn new(token: &str) -> Result<Self, String> {
        if token.is_empty() {
            return Err("Add a GitHub token first".into());
        }
        let client = reqwest::Client::builder()
            .user_agent("FerroCode")
            .timeout(Duration::from_secs(60))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Github { client, token: token.to_string() })
    }

    async fn call(&self, method: Method, path: &str, body: Option<Value>) -> Result<(u16, Value), String> {
        let mut req = self
            .client
            .request(method, format!("https://api.github.com{path}"))
            .bearer_auth(&self.token)
            .header("Accept", "application/vnd.github+json");
        if let Some(b) = body {
            req = req.json(&b);
        }
        let res = req.send().await.map_err(|e| e.to_string())?;
        let status = res.status().as_u16();
        Ok((status, res.json().await.unwrap_or(Value::Null)))
    }

    async fn ok(&self, method: Method, path: &str, body: Option<Value>) -> Result<Value, String> {
        let (status, v) = self.call(method, path, body).await?;
        if status >= 300 {
            return Err(format!("GitHub {status}: {}", v["message"].as_str().unwrap_or("request failed")));
        }
        Ok(v)
    }
}

/// Files to upload, as (repo path, content).
fn project(root: &Path, folder: &str, id: &str) -> Result<Vec<(String, String)>, String> {
    let dir = if folder.is_empty() { root.to_path_buf() } else { engine::safe_path(root, folder)? };
    let mut files = Vec::new();
    for (rel, is_dir) in engine::walk(&dir) {
        // Workflows from the folder are left out; only ours runs.
        if !is_dir && !rel.starts_with(".github/") && rel != "ferro.yml" {
            let text = engine::read(&dir, &rel)?;
            files.push((rel, text));
        }
    }
    let has = |n: &str| files.iter().any(|f| f.0 == n);
    if !has("settings.gradle") && !has("settings.gradle.kts") {
        if !has("index.html") {
            return Err("The folder needs an index.html (web app) or settings.gradle (Android project)".into());
        }
        for f in &mut files {
            f.0 = format!("app/src/main/assets/www/{}", f.0);
        }
        files.push(("settings.gradle".into(), SETTINGS.into()));
        files.push(("app/build.gradle".into(), APP_GRADLE.replace("@ID@", id)));
        files.push(("app/src/main/AndroidManifest.xml".into(), MANIFEST.replace("@NAME@", id)));
        files.push(("app/src/main/java/com/ferrocode/webapp/MainActivity.java".into(), ACTIVITY.into()));
    }
    files.push((".github/workflows/apk.yml".into(), WORKFLOW.into()));
    files.push((MARKER.into(), "Made by FerroCode. This repo is overwritten on each build.\n".into()));
    Ok(files)
}

pub async fn build(root: &Path, folder: &str, token: &str) -> Result<Value, String> {
    let name = folder.rsplit('/').next().unwrap_or("");
    let mut id: String = name.to_lowercase().chars().filter(char::is_ascii_alphanumeric).collect();
    if !id.starts_with(|c: char| c.is_ascii_alphabetic()) {
        id = format!("app{id}");
    }
    let files = project(root, folder, &id)?;
    let gh = Github::new(token)?;
    let user = gh.ok(Method::GET, "/user", None).await?;
    let owner = user["login"].as_str().ok_or("Could not read your GitHub name")?;
    let repo = format!("ferrocode-build-{id}");
    let base = format!("/repos/{owner}/{repo}");

    let (status, _) = gh.call(Method::GET, &base, None).await?;
    if status == 404 {
        gh.ok(Method::POST, "/user/repos", Some(json!({"name": repo, "private": true, "auto_init": true}))).await?;
        tokio::time::sleep(Duration::from_secs(3)).await;
    } else {
        // Never overwrite a repository that this app did not make.
        let (marker, _) = gh.call(Method::GET, &format!("{base}/contents/{MARKER}"), None).await?;
        if marker != 200 {
            return Err(format!("{owner}/{repo} exists and was not made by this app"));
        }
    }
    let head = gh.ok(Method::GET, &format!("{base}/git/ref/heads/main"), None).await?;
    let tree: Vec<Value> = files
        .iter()
        .map(|(p, c)| json!({"path": p, "mode": "100644", "type": "blob", "content": c}))
        .collect();
    let tree = gh.ok(Method::POST, &format!("{base}/git/trees"), Some(json!({"tree": tree}))).await?;
    let commit = gh
        .ok(Method::POST, &format!("{base}/git/commits"), Some(json!({"message": "Build from FerroCode", "tree": tree["sha"], "parents": [head["object"]["sha"]]})))
        .await?;
    gh.ok(Method::PATCH, &format!("{base}/git/refs/heads/main"), Some(json!({"sha": commit["sha"]}))).await?;
    Ok(json!({"repo": format!("{owner}/{repo}"), "sha": commit["sha"]}))
}

pub async fn state(repo: &str, sha: &str, token: &str) -> Result<Value, String> {
    let gh = Github::new(token)?;
    let v = gh.ok(Method::GET, &format!("/repos/{repo}/actions/runs?head_sha={sha}"), None).await?;
    let run = &v["workflow_runs"][0];
    Ok(json!({"status": run["status"], "conclusion": run["conclusion"], "log": run["html_url"],
              "download": format!("https://github.com/{repo}/releases/latest")}))
}
