//! Pure-std logic: syntax highlighting and sandboxed workspace file access.

use std::fs;
use std::path::{Component, Path, PathBuf};

pub const MAX_FILE: u64 = 2 * 1024 * 1024;

fn esc(out: &mut String, s: &[char]) {
    for &c in s {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(c),
        }
    }
}

fn span(out: &mut String, class: &str, s: &[char]) {
    out.push_str("<span class=\"");
    out.push_str(class);
    out.push_str("\">");
    esc(out, s);
    out.push_str("</span>");
}

fn starts(c: &[char], i: usize, pat: &str) -> bool {
    let mut j = i;
    for p in pat.chars() {
        if c.get(j) != Some(&p) {
            return false;
        }
        j += 1;
    }
    true
}

/// Index just past the next `pat` at or after `i`, or the end of input.
fn past(c: &[char], mut i: usize, pat: &str) -> usize {
    while i < c.len() {
        if starts(c, i, pat) {
            return i + pat.chars().count();
        }
        i += 1;
    }
    c.len()
}

fn line_end(c: &[char], mut i: usize) -> usize {
    while i < c.len() && c[i] != '\n' {
        i += 1;
    }
    i
}

/// End of a quoted string starting at `i`. Stops at newline unless `multi`.
fn quoted(c: &[char], i: usize, q: char, multi: bool) -> usize {
    let mut j = i + 1;
    while j < c.len() {
        if c[j] == '\\' {
            j += 2;
            continue;
        }
        if c[j] == q {
            return j + 1;
        }
        if c[j] == '\n' && !multi {
            return j;
        }
        j += 1;
    }
    c.len()
}

struct Lang {
    line: &'static [&'static str],
    block: Option<(&'static str, &'static str)>,
    quotes: &'static str,
    kw: &'static str,
}

const C_LINE: &[&str] = &["//"];
const HASH: &[&str] = &["#"];
const C_BLOCK: Option<(&str, &str)> = Some(("/*", "*/"));

fn lang(ext: &str) -> Lang {
    let (line, block, quotes, kw): (&[&str], _, &str, &str) = match ext {
        "rs" => (C_LINE, C_BLOCK, "\"", "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while"),
        "js" | "jsx" | "ts" | "tsx" | "mjs" => (C_LINE, C_BLOCK, "\"'`", "as async await break case catch class const continue default delete do else export extends false finally for from function if import in instanceof interface let new null of return static super switch this throw true try type typeof undefined var void while yield"),
        "py" => (HASH, None, "\"'", "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return self True try while with yield"),
        "c" | "h" | "cpp" | "cc" | "hpp" | "cxx" => (C_LINE, C_BLOCK, "\"'", "auto bool break case catch char class const continue default delete do double else enum extern false float for goto if inline int long namespace new nullptr private protected public return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while"),
        "java" | "kt" | "kts" | "gradle" => (C_LINE, C_BLOCK, "\"'", "abstract as boolean break byte case catch char class companion continue data default do double else enum extends false final finally float for fun if implements import in int interface is long new null object override package private protected public return short static super suspend switch this throw throws true try val var void when while"),
        "go" => (C_LINE, C_BLOCK, "\"'`", "break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var"),
        "sh" | "bash" | "zsh" => (HASH, None, "\"'", "case do done elif else esac exit export fi for function if in local return then until while"),
        "toml" | "yaml" | "yml" | "properties" => (HASH, None, "\"'", "true false null yes no"),
        "lua" => (&["--"], None, "\"'", "and break do else elseif end false for function goto if in local nil not or repeat return then true until while"),
        "json" => (&[], None, "\"", "true false null"),
        "css" => (&[], C_BLOCK, "\"'", ""),
        "scss" | "less" => (C_LINE, C_BLOCK, "\"'", ""),
        "php" => (&["//", "#"], C_BLOCK, "\"'", "abstract and array as break case catch class clone const continue declare default do echo else elseif empty extends false final finally fn for foreach function global if implements include interface isset list namespace new null or private protected public require return static switch this throw trait true try use var while yield"),
        "rb" => (HASH, None, "\"'", "alias and begin break case class def defined do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield"),
        "swift" => (C_LINE, C_BLOCK, "\"", "as break case catch class continue default defer do else enum extension false fallthrough for func guard if import in init is let nil private protocol public repeat return self static struct super switch throw throws true try typealias var where while"),
        "sql" => (&["--"], C_BLOCK, "\"'", "add all alter and as asc between by case create database default delete desc distinct drop else end exists from group having in index insert into is join key left like limit not null on or order outer primary references right select set table then union unique update values view when where"),
        "dart" => (C_LINE, C_BLOCK, "\"'", "abstract as async await break case catch class const continue default do dynamic else enum extends false final finally for if implements import in is late library new null on part required return static super switch this throw true try typedef var void while with yield"),
        "cs" => (C_LINE, C_BLOCK, "\"'", "abstract as async await base bool break byte case catch char class const continue decimal default do double else enum false finally float for foreach if in int interface internal is lock long namespace new null object out override private protected public readonly ref return sealed short static string struct switch this throw true try typeof uint ulong using var virtual void while"),
        "zig" => (C_LINE, None, "\"'", "align and anytype break catch const continue defer else enum errdefer error export extern fn for if inline orelse pub return struct switch test try union unreachable var while"),
        "ini" | "cfg" | "conf" | "env" => (&[";", "#"], None, "\"'", "true false yes no on off"),
        "dockerfile" => (HASH, None, "\"'", "add arg cmd copy entrypoint env expose from healthcheck label maintainer run shell stopsignal user volume workdir"),
        "makefile" | "mk" => (HASH, None, "\"'", "ifeq ifneq ifdef ifndef else endif include define endef"),
        _ => (&[], None, "", ""),
    };
    Lang { line, block, quotes, kw }
}

/// Returns HTML-escaped source with `<span class="..">` around tokens.
pub fn highlight(code: &str, ext: &str) -> String {
    let c: Vec<char> = code.chars().collect();
    match ext {
        "html" | "htm" | "xml" | "svg" | "vue" | "svelte" | "xaml" | "plist" | "xsd" => markup(&c),
        "md" | "markdown" => markdown(code),
        _ => generic(&c, ext),
    }
}

fn generic(c: &[char], ext: &str) -> String {
    let l = lang(ext);
    let mut out = String::with_capacity(c.len() * 2);
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        // In shell scripts `#` only starts a comment at a word boundary.
        let boundary = i == 0 || c[i - 1].is_whitespace() || !matches!(ext, "sh" | "bash" | "zsh");
        if boundary && l.line.iter().any(|p| starts(c, i, p)) {
            let block_lua = ext == "lua" && starts(c, i, "--[[");
            let e = if block_lua { past(c, i + 4, "]]") } else { line_end(c, i) };
            span(&mut out, "com", &c[i..e]);
            i = e;
        } else if let Some((open, close)) = l.block.filter(|b| starts(c, i, b.0)) {
            let e = past(c, i + open.len(), close);
            span(&mut out, "com", &c[i..e]);
            i = e;
        } else if ext == "py" && (starts(c, i, "\"\"\"") || starts(c, i, "'''")) {
            let q: String = c[i..i + 3].iter().collect();
            let e = past(c, i + 3, &q);
            span(&mut out, "str", &c[i..e]);
            i = e;
        } else if ext == "rs" && ch == '\'' {
            // Char literal ('a', '\n') versus lifetime ('a).
            let is_char = c.get(i + 1) == Some(&'\\') || c.get(i + 2) == Some(&'\'');
            let mut e = i + 1;
            if is_char {
                e = quoted(c, i, '\'', false);
            } else {
                while e < c.len() && (c[e].is_alphanumeric() || c[e] == '_') {
                    e += 1;
                }
            }
            span(&mut out, if is_char { "str" } else { "typ" }, &c[i..e]);
            i = e;
        } else if l.quotes.contains(ch) {
            let e = quoted(c, i, ch, ch == '`' || ext == "rs" || ext == "sh");
            let key = ext == "json" && c[e..].iter().find(|x| !x.is_whitespace()) == Some(&':');
            span(&mut out, if key { "prop" } else { "str" }, &c[i..e]);
            i = e;
        } else if ch.is_ascii_digit() {
            let mut e = i + 1;
            while e < c.len() && (c[e].is_ascii_alphanumeric() || c[e] == '_' || (c[e] == '.' && c.get(e + 1).is_some_and(|d| d.is_ascii_digit()))) {
                e += 1;
            }
            span(&mut out, "num", &c[i..e]);
            i = e;
        } else if ch.is_alphabetic() || ch == '_' || (ch == '@' && matches!(ext, "css" | "scss" | "less")) {
            let css = matches!(ext, "css" | "scss" | "less");
            let mut e = i + 1;
            while e < c.len() && (c[e].is_alphanumeric() || c[e] == '_' || (css && c[e] == '-')) {
                e += 1;
            }
            let word: String = c[i..e].iter().collect();
            let next = c.get(e).copied();
            let key = if matches!(ext, "sql" | "dockerfile") { word.to_lowercase() } else { word.clone() };
            if ch == '@' || l.kw.split(' ').any(|k| k == key) {
                span(&mut out, "kw", &c[i..e]);
            } else if next == Some('(') || (ext == "rs" && next == Some('!') && c.get(e + 1) != Some(&'=')) {
                span(&mut out, "fun", &c[i..e]);
            } else if css && next == Some(':') {
                span(&mut out, "prop", &c[i..e]);
            } else if ch.is_uppercase() {
                span(&mut out, "typ", &c[i..e]);
            } else {
                esc(&mut out, &c[i..e]);
            }
            i = e;
        } else {
            esc(&mut out, &c[i..i + 1]);
            i += 1;
        }
    }
    out
}

fn markup(c: &[char]) -> String {
    let mut out = String::new();
    let mut i = 0;
    let mut in_tag = false;
    while i < c.len() {
        if !in_tag && starts(c, i, "<!--") {
            let e = past(c, i + 4, "-->");
            span(&mut out, "com", &c[i..e]);
            i = e;
        } else if !in_tag && c[i] == '<' && c.get(i + 1).is_some_and(|x| x.is_alphabetic() || "/!?".contains(*x)) {
            let mut e = i + 2;
            while e < c.len() && !c[e].is_whitespace() && c[e] != '>' {
                e += 1;
            }
            span(&mut out, "kw", &c[i..e]);
            in_tag = true;
            i = e;
        } else if in_tag && (c[i] == '"' || c[i] == '\'') {
            let e = quoted(c, i, c[i], true);
            span(&mut out, "str", &c[i..e]);
            i = e;
        } else if in_tag && c[i] == '>' {
            span(&mut out, "kw", &c[i..i + 1]);
            in_tag = false;
            i += 1;
        } else if in_tag && c[i].is_alphabetic() {
            let mut e = i + 1;
            while e < c.len() && (c[e].is_alphanumeric() || "-_:".contains(c[e])) {
                e += 1;
            }
            span(&mut out, "prop", &c[i..e]);
            i = e;
        } else {
            esc(&mut out, &c[i..i + 1]);
            i += 1;
        }
    }
    out
}

fn markdown(code: &str) -> String {
    let mut out = String::new();
    let mut fenced = false;
    for (n, line) in code.split('\n').enumerate() {
        if n > 0 {
            out.push('\n');
        }
        let c: Vec<char> = line.chars().collect();
        let fence = line.trim_start().starts_with("```");
        if fence || fenced {
            span(&mut out, "str", &c);
            fenced ^= fence;
        } else if line.starts_with('#') {
            span(&mut out, "kw", &c);
        } else if line.starts_with('>') {
            span(&mut out, "com", &c);
        } else {
            esc(&mut out, &c);
        }
    }
    out
}

/// Joins a relative path onto the workspace, refusing anything that escapes it.
pub fn safe_path(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let p = Path::new(rel);
    if rel.is_empty() || !p.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(format!("Invalid path: {rel}"));
    }
    Ok(root.join(p))
}

/// (relative path, is_dir), directories before files at each level.
pub fn walk(root: &Path) -> Vec<(String, bool)> {
    fn go(root: &Path, dir: &Path, out: &mut Vec<(String, bool)>) {
        let Ok(rd) = fs::read_dir(dir) else { return };
        let mut items: Vec<(bool, PathBuf)> = rd
            .flatten()
            .filter_map(|e| e.file_type().ok().map(|t| (t.is_dir(), e.path())))
            .collect();
        items.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        for (is_dir, path) in items {
            if out.len() >= 2000 {
                return;
            }
            if let Ok(rel) = path.strip_prefix(root) {
                out.push((rel.to_string_lossy().into_owned(), is_dir));
            }
            if is_dir {
                go(root, &path, out);
            }
        }
    }
    let mut out = Vec::new();
    go(root, root, &mut out);
    out
}

pub fn read(root: &Path, rel: &str) -> Result<String, String> {
    let p = safe_path(root, rel)?;
    if fs::metadata(&p).map_err(|e| e.to_string())?.len() > MAX_FILE {
        return Err("File is larger than 2 MB".into());
    }
    fs::read_to_string(p).map_err(|e| {
        if e.kind() == std::io::ErrorKind::InvalidData {
            "This file is not text".to_string()
        } else {
            e.to_string()
        }
    })
}

pub fn write(root: &Path, rel: &str, text: &str) -> Result<(), String> {
    let p = safe_path(root, rel)?;
    if let Some(d) = p.parent() {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    fs::write(p, text).map_err(|e| e.to_string())
}

/// (path, line number, line text) for case-insensitive matches.
pub fn search(root: &Path, query: &str) -> Vec<(String, usize, String)> {
    let q = query.to_lowercase();
    let mut hits = Vec::new();
    if q.is_empty() {
        return hits;
    }
    for (rel, is_dir) in walk(root) {
        if is_dir {
            continue;
        }
        let Ok(text) = read(root, &rel) else { continue };
        for (n, line) in text.lines().enumerate() {
            if line.to_lowercase().contains(&q) {
                hits.push((rel.clone(), n + 1, line.trim().chars().take(120).collect()));
                if hits.len() >= 200 {
                    return hits;
                }
            }
        }
    }
    hits
}

/// VS Code theme and snippet files allow comments and trailing commas.
pub fn strip_jsonc(src: &str) -> String {
    let c: Vec<char> = src.trim_start_matches('\u{feff}').chars().collect();
    let mut out: Vec<char> = Vec::with_capacity(c.len());
    let mut i = 0;
    while i < c.len() {
        if c[i] == '"' {
            let e = quoted(&c, i, '"', true);
            out.extend_from_slice(&c[i..e]);
            i = e;
        } else if starts(&c, i, "//") {
            i = line_end(&c, i);
        } else if starts(&c, i, "/*") {
            i = past(&c, i + 2, "*/");
        } else {
            if c[i] == '}' || c[i] == ']' {
                if let Some(p) = out.iter().rposition(|x| !x.is_whitespace()) {
                    if out[p] == ',' {
                        out.remove(p);
                    }
                }
            }
            out.push(c[i]);
            i += 1;
        }
    }
    out.into_iter().collect()
}

/// Turns a VS Code snippet body into plain text: `${1:name}` becomes `name`, `$0` vanishes.
pub fn plain_snippet(body: &str) -> String {
    let c: Vec<char> = body.chars().collect();
    let mut out = String::new();
    let mut depth = 0usize;
    let mut i = 0;
    while i < c.len() {
        if c[i] == '\\' && c.get(i + 1).is_some_and(|x| "$}\\".contains(*x)) {
            out.push(c[i + 1]);
            i += 2;
        } else if c[i] == '$' && c.get(i + 1).is_some_and(|x| x.is_ascii_digit()) {
            i += 1;
            while i < c.len() && c[i].is_ascii_digit() {
                i += 1;
            }
        } else if starts(&c, i, "${") {
            // Skip the tab stop number or variable name, keep any default text.
            let mut j = i + 2;
            while j < c.len() && (c[j].is_ascii_alphanumeric() || c[j] == '_') {
                j += 1;
            }
            if c.get(j) == Some(&':') {
                depth += 1;
                i = j + 1;
            } else {
                i = past(&c, j, "}");
            }
        } else if c[i] == '}' && depth > 0 {
            depth -= 1;
            i += 1;
        } else {
            out.push(c[i]);
            i += 1;
        }
    }
    out
}

/// Wandbox language name for a file extension.
pub fn run_language(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "c" => "C",
        "cpp" | "cc" | "cxx" => "C++",
        "rs" => "Rust",
        "py" => "Python",
        "js" | "mjs" => "JavaScript",
        "ts" => "TypeScript",
        "java" => "Java",
        "go" => "Go",
        "rb" => "Ruby",
        "php" => "PHP",
        "lua" => "Lua",
        "sh" => "Bash script",
        "cs" => "C#",
        "swift" => "Swift",
        "hs" => "Haskell",
        "pl" => "Perl",
        "zig" => "Zig",
        "nim" => "Nim",
        "d" => "D",
        "pas" => "Pascal",
        "scala" => "Scala",
        "erl" => "Erlang",
        "ex" | "exs" => "Elixir",
        "jl" => "Julia",
        "r" => "R",
        "sql" => "SQL",
        _ => return None,
    })
}

/// Decodes `%20`-style escapes in a URL path.
pub fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |x: u8| (x as char).to_digit(16);
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text_of(html: &str) -> String {
        let mut out = String::new();
        let mut tag = false;
        for c in html.chars() {
            match c {
                '<' => tag = true,
                '>' => tag = false,
                c if !tag => out.push(c),
                _ => {}
            }
        }
        out.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
    }

    #[test]
    fn highlighting_never_changes_the_text() {
        let samples = ["fn a<'a>(x: &'a str) { println!(\"<{x}>\"); } // hi", "\"open", "/* open", "'", "'\\", "<a b=\"c", "<!-- x", "```\n# y", "\"\"\"doc", "é ü 漢 = 1.5e3 --[[ z"];
        for ext in ["rs", "js", "py", "c", "json", "css", "html", "md", "lua", "sh", "txt", "php", "rb", "sql", "dockerfile", "ini", "scss", "vue", "swift", "cs", "dart"] {
            for s in samples {
                assert_eq!(text_of(&highlight(s, ext)), s, "{ext}: {s}");
            }
        }
    }

    #[test]
    fn classifies_tokens() {
        let h = highlight("fn main() { let x = 5; }", "rs");
        assert!(h.contains("<span class=\"kw\">fn</span>"));
        assert!(h.contains("<span class=\"fun\">main</span>"));
        assert!(h.contains("<span class=\"num\">5</span>"));
    }

    #[test]
    fn reads_vscode_formats() {
        assert_eq!(strip_jsonc("{\"a\":\"//x,}\", // c\n \"b\":[1,], /* d */ }"), "{\"a\":\"//x,}\", \n \"b\":[1]  }");
        assert_eq!(plain_snippet("for ${1:i} in ${2:iter} {\n\t$0\n}"), "for i in iter {\n\t\n}");
        assert_eq!(plain_snippet("${TM_FILENAME} \\$x ${1:a ${2:b}}"), " $x a b");
    }

    #[test]
    fn decodes_urls() {
        assert_eq!(percent_decode("a%20b/%C3%A9%zz%2"), "a b/é%zz%2");
    }

    #[test]
    fn sql_keywords_ignore_case() {
        let h = highlight("select 1 -- hi\nFROM t", "sql");
        assert!(h.contains("<span class=\"kw\">select</span>"));
        assert!(h.contains("<span class=\"kw\">FROM</span>"));
        assert!(h.contains("<span class=\"com\">-- hi</span>"));
        assert!(highlight("FROM alpine", "dockerfile").contains("<span class=\"kw\">FROM</span>"));
    }

    #[test]
    fn blocks_path_escape() {
        let r = Path::new("/w");
        for bad in ["", "..", "../x", "a/../../x", "/etc/passwd"] {
            assert!(safe_path(r, bad).is_err(), "{bad}");
        }
        assert!(safe_path(r, "src/main.rs").is_ok());
    }
}
