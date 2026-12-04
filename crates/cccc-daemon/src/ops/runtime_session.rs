use cccc_contracts::utc_now;
use cccc_core::{GroupStore, HomeLayout};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

pub(crate) mod antigravity;
mod claude;
mod grok;
#[cfg(test)]
mod grok_tests;
pub(crate) mod native_acp;
mod opencode;
pub(crate) use opencode::valid_opencode_session_id;
pub(crate) mod pi;
mod replaced;
pub(crate) mod resume_failure;
pub use claude::{
    ResumeBlocked as ClaudeResumeBlocked, is_resume_blocked as is_claude_resume_blocked,
    prepare_managed as prepare_claude_managed_session,
    record_managed as record_claude_managed_session,
    record_resume_failure as record_claude_resume_failure,
    retry_failed_resume as retry_failed_claude_resume,
};
pub use grok::{
    GrokWorkspaceKey, grok_provider_cwd, prepare_managed as prepare_grok_managed_session,
    record_managed as record_grok_managed_session,
};
pub use opencode::{
    prepare_managed as prepare_opencode_managed_session,
    record_managed as record_opencode_managed_session,
};

const NO_RESUME_VALUES: [&str; 4] = ["0", "false", "no", "off"];
const MANAGED_RECORD_VERSION: u64 = 2;
const CODEX_MANAGED_TRANSPORT: &str = "codex_app_server";

pub fn prepare_codex_app_thread(
    home: &HomeLayout,
    group_id: &str,
    actor_id: &str,
    cwd: &Path,
    command: &[String],
    environment: &std::collections::BTreeMap<String, String>,
    model: &str,
) -> std::io::Result<Option<resume_failure::ResumeAttempt>> {
    if !resume_enabled() {
        return Ok(None);
    }
    let Ok(mut document) = read(home, group_id, actor_id) else {
        return Ok(None);
    };
    if document.get("v").and_then(Value::as_u64) != Some(MANAGED_RECORD_VERSION)
        || string(&document, "kind") != "runtime_session"
        || string(&document, "transport") != CODEX_MANAGED_TRANSPORT
        || string(&document, "runtime") != "codex"
        || string(&document, "workspace_path") != workspace_path(cwd)
        || string(&document, "command_fingerprint") != app_thread_command_fingerprint(command)
        || string(&document, "model") != model.trim()
        || string(&document, "identity_fingerprint")
            != codex_identity_fingerprint(command, environment)
        || !string(&document, "provider_session_id").is_empty()
    {
        return Ok(None);
    }
    let thread_id = string(&document, "provider_thread_id");
    if thread_id.is_empty() {
        return Ok(None);
    }
    let attempt = resume_failure::begin(&mut document, thread_id)?;
    write(home, group_id, actor_id, &document)?;
    Ok(attempt)
}

pub struct CodexAppThread<'a> {
    pub id: &'a str,
    pub resumed: bool,
}

pub fn record_codex_app_thread(
    home: &HomeLayout,
    group_id: &str,
    actor_id: &str,
    cwd: &Path,
    command: &[String],
    environment: &std::collections::BTreeMap<String, String>,
    thread: CodexAppThread<'_>,
) -> std::io::Result<()> {
    let thread_id = thread.id;
    if !resume_enabled() {
        return Ok(());
    }
    if thread_id.trim().is_empty() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "empty Codex app-server thread id",
        ));
    }
    let now = utc_now();
    let document = Map::from_iter([
        ("v".into(), json!(MANAGED_RECORD_VERSION)),
        ("kind".into(), json!("runtime_session")),
        ("transport".into(), json!(CODEX_MANAGED_TRANSPORT)),
        ("group_id".into(), json!(group_id)),
        ("actor_id".into(), json!(actor_id)),
        ("runtime".into(), json!("codex")),
        ("workspace_path".into(), json!(workspace_path(cwd))),
        (
            "command_fingerprint".into(),
            json!(app_thread_command_fingerprint(command)),
        ),
        ("model".into(), json!(model_from_command(command))),
        (
            "identity_fingerprint".into(),
            json!(codex_identity_fingerprint(command, environment)),
        ),
        ("provider_session_id".into(), json!("")),
        ("provider_thread_id".into(), json!(thread_id.trim())),
        ("resume_command_hint".into(), json!("")),
        (
            "captured_from".into(),
            json!(if thread.resumed {
                "app_server_thread_resume"
            } else {
                "app_server_thread_start"
            }),
        ),
        ("status".into(), json!("usable")),
        ("resume_eligible".into(), json!(true)),
        ("last_seen_at".into(), json!(now)),
        ("last_resume_attempt_at".into(), json!("")),
        ("last_resume_error".into(), json!("")),
        ("failure_count".into(), json!(0)),
        ("updated_at".into(), json!(utc_now())),
    ]);
    write_recorded(home, group_id, actor_id, document)
}

pub fn remove(home: &HomeLayout, group_id: &str, actor_id: &str) -> std::io::Result<()> {
    let path = selected_path(home, group_id, actor_id)?;
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

pub fn snapshot(
    home: &HomeLayout,
    group_id: &str,
    actor_id: &str,
) -> std::io::Result<Option<Map<String, Value>>> {
    let session_path = selected_path(home, group_id, actor_id)?;
    if !session_path.exists() {
        return Ok(None);
    }
    let value: Value = cccc_core::fs::read_json(&session_path)?;
    value
        .as_object()
        .cloned()
        .map(Some)
        .ok_or_else(|| std::io::Error::other("runtime session receipt is not an object"))
}

pub fn restore_snapshot(
    home: &HomeLayout,
    group_id: &str,
    actor_id: &str,
    snapshot: Option<&Map<String, Value>>,
) -> std::io::Result<()> {
    if let Some(document) = snapshot {
        cccc_core::fs::write_json(&selected_path(home, group_id, actor_id)?, document)
    } else {
        remove(home, group_id, actor_id)
    }
}

/// Called once a managed launch is attached. A notice that cannot be written
/// is only logged: the start already succeeded, and the receipt keeps the fact.
pub(crate) fn announce_replaced(home: &HomeLayout, group_id: &str, actor_id: &str) {
    let Ok(path) = selected_path(home, group_id, actor_id) else {
        return;
    };
    let Some(noted) = replaced::take_unannounced(&path) else {
        return;
    };
    let appended = GroupStore::new(home.clone())
        .and_then(|store| store.ledger_path(group_id))
        .and_then(|ledger| {
            cccc_core::ledger::append(&ledger, &replaced::notice(group_id, actor_id, &noted))
        });
    if let Err(error) = appended {
        tracing::warn!(%error, %group_id, %actor_id, "failed to record that a saved conversation was not resumed");
    }
}

/// When the member's saved-conversation note was last written; `Null` when it has none.
pub(crate) fn replaced_at(home: &HomeLayout, group_id: &str, actor_id: &str) -> Value {
    actor_fields(home, group_id, actor_id)
        .remove("runtime_session_replaced_at")
        .unwrap_or(Value::Null)
}

/// What a start that began a new conversation instead of the saved one tells the person who
/// started it: the note written since `before`, with its reasons and the user-facing sentence.
pub(crate) fn replaced_since(
    home: &HomeLayout,
    group_id: &str,
    actor_id: &str,
    before: &Value,
) -> Option<Value> {
    let mut fields = actor_fields(home, group_id, actor_id);
    let at = fields.remove("runtime_session_replaced_at")?;
    if !at.is_string() || &at == before {
        return None;
    }
    let reasons = fields
        .remove("runtime_session_replaced_reasons")
        .filter(Value::is_array)
        .unwrap_or_else(|| serde_json::json!([]));
    let message = replaced::message(actor_id, &reasons);
    Some(serde_json::json!({"at": at, "reasons": reasons, "message": message}))
}

pub fn actor_fields(home: &HomeLayout, group_id: &str, actor_id: &str) -> Map<String, Value> {
    let acp = selected_acp(home, group_id, actor_id).ok().flatten();
    let path = surface_path(home, group_id, actor_id, acp);
    let receipt = path
        .as_ref()
        .ok()
        .and_then(|path| cccc_core::fs::read_json::<Value>(path).ok())
        .unwrap_or_default();
    let mut fields = if let Some(runtime) = acp {
        let usable = if runtime == cccc_contracts::ActorRuntime::Antigravity {
            path.is_ok_and(|path| path.is_file())
        } else {
            receipt["attempted"] == true
        };
        Map::from_iter([
            (
                "runtime_session_status".into(),
                if usable { json!("usable") } else { Value::Null },
            ),
            ("runtime_session_resume_eligible".into(), json!(usable)),
            ("runtime_session_last_resume_error".into(), Value::Null),
        ])
    } else {
        let empty = Map::new();
        let document = receipt.as_object().unwrap_or(&empty);
        Map::from_iter([
            (
                "runtime_session_status".into(),
                nullable_string(document, "status"),
            ),
            (
                "runtime_session_resume_eligible".into(),
                document
                    .get("resume_eligible")
                    .cloned()
                    .filter(Value::is_boolean)
                    .unwrap_or(Value::Null),
            ),
            (
                "runtime_session_last_resume_error".into(),
                nullable_string(document, "last_resume_error"),
            ),
        ])
    };
    fields.extend(replaced::actor_fields(&receipt));
    fields
}

fn selected_acp(
    home: &HomeLayout,
    group: &str,
    actor: &str,
) -> std::io::Result<Option<cccc_contracts::ActorRuntime>> {
    let group = GroupStore::new(home.clone())?.load(group)?;
    let Some(actor) = group.actors.iter().find(|item| item.id == actor) else {
        return Ok(None);
    };
    let effective = super::actor_profile_runtime::resolve(home, actor)
        .map_err(|error| std::io::Error::other(error.message))?;
    Ok(effective
        .runtime
        .is_headless_acp(effective.runtime_mode)
        .then_some(effective.runtime))
}

fn selected_path(home: &HomeLayout, group: &str, actor: &str) -> std::io::Result<PathBuf> {
    surface_path(home, group, actor, selected_acp(home, group, actor)?)
}

/// The receipt of the surface the Actor currently runs on: an ACP runtime
/// keeps its own file beside the shared one.
fn surface_path(
    home: &HomeLayout,
    group: &str,
    actor: &str,
    acp: Option<cccc_contracts::ActorRuntime>,
) -> std::io::Result<PathBuf> {
    match acp {
        Some(cccc_contracts::ActorRuntime::Antigravity) => {
            antigravity::receipt_path(home, group, actor)
        }
        Some(runtime) => native_acp::receipt_path(home, group, actor, runtime),
        None => path(home, group, actor),
    }
}

fn read(home: &HomeLayout, group_id: &str, actor_id: &str) -> std::io::Result<Map<String, Value>> {
    let value: Value = cccc_core::fs::read_json(&path(home, group_id, actor_id)?)?;
    value
        .as_object()
        .cloned()
        .ok_or_else(|| std::io::Error::other("runtime session document is not an object"))
}

fn write(
    home: &HomeLayout,
    group_id: &str,
    actor_id: &str,
    document: &Map<String, Value>,
) -> std::io::Result<()> {
    cccc_core::fs::write_json(&path(home, group_id, actor_id)?, document)
}

/// Persist the receipt of the conversation a launch now uses.
fn write_recorded(
    home: &HomeLayout,
    group_id: &str,
    actor_id: &str,
    document: Map<String, Value>,
) -> std::io::Result<()> {
    replaced::write_recorded(&path(home, group_id, actor_id)?, Value::Object(document))
}

fn path(home: &HomeLayout, group_id: &str, actor_id: &str) -> std::io::Result<PathBuf> {
    let safe_actor_id = actor_id
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
        || (!actor_id.is_empty()
            && !actor_id.contains(['/', '\\'])
            && actor_id != "."
            && actor_id != "..");
    if !safe_actor_id {
        return Err(std::io::Error::other("invalid actor id"));
    }
    Ok(GroupStore::new(home.clone())?
        .state_dir(group_id)?
        .join("runtime_sessions")
        .join(format!("{actor_id}.json")))
}

fn command_fingerprint(command: &[String]) -> String {
    let raw = serde_json::to_vec(&json!({"argv":command})).unwrap_or_default();
    format!("{:x}", Sha256::digest(raw))
}

fn app_thread_command_fingerprint(command: &[String]) -> String {
    let stable = stable_app_thread_command(command);
    let raw = serde_json::to_vec(&json!({"argv":stable})).unwrap_or_default();
    format!("{:x}", Sha256::digest(raw))
}

fn codex_identity_fingerprint(
    command: &[String],
    environment: &std::collections::BTreeMap<String, String>,
) -> String {
    cccc_core::codex_voice_settings::ResolvedAgentRuntime {
        runtime: cccc_contracts::ActorRuntime::Codex,
        runtime_mode: cccc_contracts::RuntimeMode::default(),
        command: command.to_vec(),
        environment: environment.clone(),
    }
    .identity_fingerprint()
}

fn stable_app_thread_command(command: &[String]) -> Vec<String> {
    if command.len() < 2
        || Path::new(&command[0])
            .file_name()
            .and_then(|value| value.to_str())
            != Some("codex")
        || command[1] != "app-server"
    {
        return command.to_vec();
    }
    let mut stable = Vec::with_capacity(command.len());
    let mut skip_next = false;
    for item in command {
        if skip_next {
            skip_next = false;
        } else if item == "--listen" {
            stable.push(item.clone());
            skip_next = true;
        } else if item.starts_with("--listen=") {
            stable.push("--listen".into());
        } else {
            stable.push(item.clone());
        }
    }
    stable
}

fn model_from_command(command: &[String]) -> String {
    for (index, item) in command.iter().enumerate() {
        if matches!(item.as_str(), "-m" | "--model") {
            return command.get(index + 1).cloned().unwrap_or_default();
        }
        if let Some(model) = item.strip_prefix("--model=") {
            return model.trim().to_owned();
        }
    }
    String::new()
}

fn valid_session_id(value: &str) -> bool {
    uuid::Uuid::parse_str(value).is_ok()
}

fn workspace_path(path: &Path) -> String {
    std::fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned()
}

fn resume_enabled() -> bool {
    std::env::var("CCCC_RUNTIME_RESUME")
        .ok()
        .map(|value| !NO_RESUME_VALUES.contains(&value.trim().to_ascii_lowercase().as_str()))
        .unwrap_or(true)
}

fn string(document: &Map<String, Value>, key: &str) -> String {
    document
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned()
}

fn nullable_string(document: &Map<String, Value>, key: &str) -> Value {
    let value = string(document, key);
    if value.is_empty() {
        Value::Null
    } else {
        Value::String(value)
    }
}
