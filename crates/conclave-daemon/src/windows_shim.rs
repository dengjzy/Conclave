use super::{Environment, Plan, executable, resolve};
use regex::Regex;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

const DP0: &str = r"(?:%~dp0|%dp0%)\\?";
const FIND_DP0: &str =
    r"GOTO start\n:find_dp0\nSET dp0=%~dp0\nEXIT /b\n:start\nSETLOCAL\nCALL :find_dp0\n";
const STRIP: &str = r"SET PATHEXT=%PATHEXT:;\.JS;=;%";
const NODE_PATH: &str = r#"(?:@IF NOT DEFINED NODE_PATH \(\n@SET "NODE_PATH=(?<node_path>[^"\r\n]*)"\n\) ELSE \(\n@SET "NODE_PATH=(?<node_path_else>[^"\r\n]*)"\n\)\n)?"#;

fn relative_capture(name: &str) -> String {
    format!(r#""{DP0}(?<{name}>[^"\r\n]+)""#)
}

static NPM_NODE: LazyLock<Regex> = LazyLock::new(|| {
    let script = relative_capture("script");
    Regex::new(&format!(r#"(?i)^@echo off\n{FIND_DP0}IF EXIST "{DP0}node\.exe" \(\nSET "_prog={DP0}node\.exe"\n\) ELSE \(\nSET "_prog=node"\n{STRIP}\n\)\nendLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & "%_prog%" +{script} +%\*$"#)).unwrap()
});
static BRANCHED_NODE: LazyLock<Regex> = LazyLock::new(|| {
    let script = relative_capture("script");
    let other = relative_capture("other");
    Regex::new(&format!(r#"(?i)^(?:@SETLOCAL\n)?{NODE_PATH}@?IF EXIST "{DP0}node\.exe" \(\n"{DP0}node\.exe" +{script} +%\*\n\) ELSE \(\n(?:@?SETLOCAL\n)?@?{STRIP}\nnode +{other} +%\*\n\)$"#)).unwrap()
});
static DIRECT: LazyLock<Regex> = LazyLock::new(|| {
    let target = relative_capture("target");
    Regex::new(&format!(
        r"(?i)^(?:@echo off\n(?:{FIND_DP0})?|(?:@SETLOCAL\n)?@?){target} +%\*$"
    ))
    .unwrap()
});

#[derive(Debug, PartialEq, Eq)]
enum Shim<'a> {
    Node {
        script: &'a str,
        node_path: Option<&'a str>,
    },
    Direct(&'a str),
}

fn is_relative(path: &str) -> bool {
    !path.contains(['%', '^', '&', '|', '<', '>', '"', ':', '\r', '\n'])
        && !Path::new(path).has_root()
}

fn parse(canonical: &str) -> Option<Shim<'_>> {
    if let Some(record) = NPM_NODE.captures(canonical) {
        let script = record.name("script")?.as_str();
        return is_relative(script).then_some(Shim::Node {
            script,
            node_path: None,
        });
    }
    if let Some(record) = BRANCHED_NODE.captures(canonical) {
        let script = record.name("script")?.as_str();
        if record.name("other")?.as_str() != script || !is_relative(script) {
            return None;
        }
        let node_path = record.name("node_path").map(|each| each.as_str());
        if let Some(value) = node_path
            && (value.contains('%')
                || record.name("node_path_else")?.as_str() != format!("{value};%NODE_PATH%"))
        {
            return None;
        }
        return Some(Shim::Node { script, node_path });
    }
    let record = DIRECT.captures(canonical)?;
    let target = record.name("target")?.as_str();
    is_relative(target).then_some(Shim::Direct(target))
}

fn shim_node(dir: &Path, env: &Environment) -> Option<PathBuf> {
    let sibling = dir.join("node.exe");
    if executable(&sibling) {
        return Some(sibling);
    }
    let mut env = env.clone();
    let dirs = std::env::split_paths(env.get(OsStr::new("PATH"))?).filter(|dir| dir.is_absolute());
    let dirs = std::env::join_paths(dirs).ok()?;
    env.insert("PATH".into(), dirs);
    resolve("node", dir, &env).filter(|node| {
        node.extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
    })
}

pub fn expand(mut plan: Plan) -> Result<Plan, String> {
    let batch = plan
        .file
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat"));
    if !batch {
        return Ok(plan);
    }
    let dir = plan.file.parent().ok_or("command-needs-shell")?;
    let contents = fs::metadata(&plan.file)
        .ok()
        .filter(|meta| meta.len() <= 64 * 1024)
        .and_then(|_| fs::read_to_string(&plan.file).ok())
        .unwrap_or_default();
    let canonical = contents
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    match parse(&canonical) {
        Some(Shim::Direct(target)) => {
            let target = dir.join(target);
            if !target.extension().is_some_and(|ext| {
                ext.eq_ignore_ascii_case("exe") || ext.eq_ignore_ascii_case("com")
            }) || !executable(&target)
            {
                return Err("command-needs-shell".into());
            }
            plan.file = target;
        }
        Some(Shim::Node { script, node_path }) => {
            let script = dir.join(script);
            if !script.is_file() {
                return Err("command-needs-shell".into());
            }
            plan.file = shim_node(dir, &plan.env).ok_or("command-needs-shell")?;
            plan.args.insert(0, script.into_os_string());
            if let Some(node_path) = node_path.filter(|text| !text.is_empty()) {
                let value = plan.env.entry("NODE_PATH".into()).or_default();
                let mut next = OsString::from(node_path);
                if !value.is_empty() {
                    next.push(";");
                    next.push(&*value);
                }
                *value = next;
            }
        }
        None => {
            let script = plan.file.with_extension("ps1");
            if !script.is_file()
                || plan
                    .args
                    .iter()
                    .any(|arg| arg.to_string_lossy().contains('"'))
            {
                return Err("command-needs-shell".into());
            }
            let dir = PathBuf::from(
                plan.env
                    .get(OsStr::new("SYSTEMROOT"))
                    .map_or_else(|| OsStr::new(r"C:\Windows"), OsString::as_os_str),
            );
            let system = dir.join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
            let path_shell = ["pwsh.exe", "powershell.exe"].into_iter().find_map(|name| {
                let mut env = plan.env.clone();
                env.insert("PATHEXT".into(), ".EXE".into());
                resolve(name, &plan.cwd, &env)
            });
            plan.file = path_shell
                .or_else(|| executable(&system).then_some(system))
                .ok_or("command-needs-shell")?;
            plan.args.splice(
                0..0,
                [
                    "-NoProfile".into(),
                    "-ExecutionPolicy".into(),
                    "Bypass".into(),
                    "-File".into(),
                    script.into_os_string(),
                ],
            );
        }
    }
    Ok(plan)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_generated_shims_and_rejects_operators() {
        assert_eq!(
            parse("@echo off\n\"%~dp0bin\\cli.exe\" %*"),
            Some(Shim::Direct(r"bin\cli.exe"))
        );
        assert_eq!(parse("@echo off\n\"%~dp0bin&bad.exe\" %*"), None);
        assert_eq!(
            parse(
                "@SETLOCAL\n@IF EXIST \"%~dp0\\node.exe\" (\n\"%~dp0\\node.exe\" \"%~dp0\\cli.js\" %*\n) ELSE (\nSET PATHEXT=%PATHEXT:;.JS;=;%\nnode \"%~dp0\\cli.js\" %*\n)"
            ),
            Some(Shim::Node {
                script: "cli.js",
                node_path: None
            })
        );
    }
}
