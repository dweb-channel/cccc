//! A managed Claude member reports its subscription limits through a status
//! line command. CCCC sets that command only in the session's own launch
//! settings (the `--settings` file CCCC writes for the member); the user's
//! Claude settings files are read, never written. A status line the user
//! already configured keeps showing: CCCC's command runs it on the same input.

use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::path::Path;

const SUBCOMMAND: [&str; 2] = ["runtime", "usage-statusline"];

/// Add the recording status line to a member's launch settings. Does nothing
/// unless the launch names the CCCC CLI, home, Group and Actor.
pub(crate) fn install(
    settings: &mut Map<String, Value>,
    environment: &BTreeMap<String, String>,
    cwd: &Path,
    config_dir: &Path,
) {
    let identity = ["CCCC_CLI", "CCCC_HOME", "CCCC_GROUP_ID", "CCCC_ACTOR_ID"]
        .map(|key| environment.get(key).map(String::as_str).unwrap_or_default());
    let [cli, home, group_id, actor_id] = identity;
    if identity.iter().any(|value| value.trim().is_empty()) {
        return;
    }
    let configured = settings
        .get("statusLine")
        .cloned()
        .filter(|value| user_command(value).is_some())
        .or_else(|| configured_status_line(cwd, config_dir));
    let mut words = vec![
        cli.to_owned(),
        SUBCOMMAND[0].to_owned(),
        SUBCOMMAND[1].to_owned(),
        "--home".into(),
        home.to_owned(),
        "--group".into(),
        group_id.to_owned(),
        "--actor".into(),
        actor_id.to_owned(),
    ];
    if let Some(command) = configured.as_ref().and_then(user_command) {
        words.extend(["--forward".into(), command.to_owned()]);
    }
    let command = words
        .iter()
        .map(|word| shell_quote(word))
        .collect::<Vec<_>>()
        .join(" ");
    // Keep the user's own options, such as padding.
    let mut line = configured
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default();
    line.insert("type".into(), json!("command"));
    line.insert("command".into(), json!(command));
    settings.insert("statusLine".into(), Value::Object(line));
}

/// The user's status line, by Claude's precedence: local project, project,
/// then user settings.
fn configured_status_line(cwd: &Path, config_dir: &Path) -> Option<Value> {
    [
        cwd.join(".claude").join("settings.local.json"),
        cwd.join(".claude").join("settings.json"),
        config_dir.join("settings.json"),
    ]
    .iter()
    .filter_map(|path| std::fs::read(path).ok())
    .filter_map(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
    .filter_map(|settings| settings.get("statusLine").cloned())
    .find(|value| user_command(value).is_some())
}

fn user_command(value: &Value) -> Option<&str> {
    if value.get("type").and_then(Value::as_str) != Some("command") {
        return None;
    }
    value
        .get("command")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|command| !command.is_empty() && !command.contains(&SUBCOMMAND.join(" ")))
}

/// Claude runs status line commands through a POSIX shell, on Windows too.
fn shell_quote(word: &str) -> String {
    format!("'{}'", word.replace('\'', r"'\''"))
}
