# FerroCode

A VS Code-style code editor for Android. Rust core (Tauri 2) with a web UI.

## Features
- Material 3 look with real SVG icons, a navigation bar and a run button. The UI is a web view on the Rust core, not Jetpack Compose.
- AI chat with Markdown, code blocks with Insert/Replace, a thinking panel and typing animation
- On-phone models: Qwen2.5 Coder 0.5B / 1.5B / 3B, Qwen3 1.7B / 4B, Qwen3.5 4B
- Opens images, audio and video; previews Markdown and CSV; imports binary files
- Highlighting for PHP, Ruby, Swift, SQL, Dart, C#, Zig, SCSS, Vue, Dockerfile, Makefile, INI and more
- HTML and SVG preview; programs that print HTML or SVG are shown as a UI
- Build an APK from a web folder or a Gradle project through GitHub
- Optional on-phone AI (llama.cpp with Qwen2.5 Coder)
- Run code (C, C++, Rust, Python, JS, TS, Java, Go and more) through wandbox.org. Your file is sent to that public service. Needs internet; one file at a time.
- `ferro.yml` sets compiler, flags and stdin per file extension
- Themes and snippets from Open VSX (extensions that run code are not supported)
- Six built-in themes, loading screen, typing effects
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
- No terminal. Running happens online. Kotlin cannot be run.
- Files live in the app's private storage. Use Import to bring files in and "Copy whole file" to take text out. Uninstalling the app deletes them.
- The API key is stored in the app's private storage, not encrypted separately.
