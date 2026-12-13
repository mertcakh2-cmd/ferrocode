# FerroCode

A VS Code-style code editor for Android. Rust core (Tauri 2) with a web UI.

## Features
- Explorer with folders, tabs, autosave, search across files, find and replace
- Syntax highlighting written in Rust: Rust, JS/TS, Python, C/C++, Java, Kotlin, Go, shell, Lua, JSON, TOML, YAML, HTML/XML, CSS, Markdown
- Command palette, symbol key bar, auto-indent, bracket pairs
- AI assistant with your own API key (Anthropic or any OpenAI-compatible server), streaming replies
- Animated panels, tabs and dialogs

## Build and publish from Termux
    pkg install unzip
    unzip ferrocode.zip && cd ferrocode
    termux-setup-storage
    bash publish.sh              # private repo
    bash publish.sh myrepo --public

GitHub Actions builds an arm64 APK and attaches it to a Release.

## Update later
    git add -A && git commit -m "change" && git push

## Signing key
`~/.ferrocode/` holds your signing key. Back it up; without it, a new build cannot install over the old one.

## Limits
- No terminal and no running code.
- Files live in the app's private storage. Use Import to bring files in and "Copy whole file" to take text out. Uninstalling the app deletes them.
- The API key is stored in the app's private storage, not encrypted separately.
