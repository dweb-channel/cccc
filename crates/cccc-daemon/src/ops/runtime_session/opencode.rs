use super::{
    command_fingerprint, model_from_command, read, resume_enabled, string, workspace_path, write,
    write_recorded,
};
use cccc_contracts::{ActorRuntime, utc_now};
use cccc_core::HomeLayout;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::path::Path;

const MANAGED_RECORD_VERSION: u64 = 2;
fn runtime_name(runtime: ActorRuntime) -> &'static str {
    if runtime == ActorRuntime::Kilo {
        "kilo"
    } else {
        "opencode"
    }
}

fn transport(runtime: ActorRuntime) -> &'static str {
    if runtime == ActorRuntime::Kilo {
        "kilo_acp_attach"
    } else {
        "opencode_http_v2"
    }
}

#[allow(clippy::too_many_arguments)]
pub fn prepare_managed(
    runtime: ActorRuntime,
    home: &HomeLayout,
    group_id: &str,
    actor_id: &str,
    cwd: &Path,
    base_command: &[String],
    environment: &BTreeMap<String, String>,
) -> std::io::Result<Option<super::resume_failure::ResumeAttempt>> {
    if !resume_enabled() {
        return Ok(None);
    }
    let Ok(mut document) = read(home, group_id, actor_id) else {
        return Ok(None);
    };
    if runtime == ActorRuntime::Opencode
        && string(&document, "runtime") == "opencode"
        && string(&document, "transport") == "opencode_acp_attach"
        && string(&document, "workspace_path") == workspace_path(cwd)
    {
        return Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "The saved OpenCode session belongs to V1. Choose New session in CCCC to start V2; the V1 receipt and provider history are retained for explicit migration with OpenCode's tools",
        ));
    }
    if document.get("v").and_then(Value::as_u64) != Some(MANAGED_RECORD_VERSION)
        || string(&document, "kind") != "runtime_session"
        || string(&document, "transport") != transport(runtime)
        || string(&document, "runtime") != runtime_name(runtime)
        || string(&document, "workspace_path") != workspace_path(cwd)
        || string(&document, "command_fingerprint") != command_fingerprint(base_command)
        || string(&document, "model") != model_from_command(base_command)
        || string(&document, "identity_fingerprint")
            != identity_fingerprint(runtime, base_command, environment)
        || !string(&document, "provider_thread_id").is_empty()
    {
        return Ok(None);
    }
    let session_id = string(&document, "provider_session_id");
    if !valid_opencode_session_id(&session_id) {
        return Ok(None);
    }
    let attempt = super::resume_failure::begin(&mut document, session_id)?;
    write(home, group_id, actor_id, &document)?;
    Ok(attempt)
}

#[allow(clippy::too_many_arguments)]
pub fn record_managed(
    runtime: ActorRuntime,
    home: &HomeLayout,
    group_id: &str,
    actor_id: &str,
    cwd: &Path,
    base_command: &[String],
    environment: &BTreeMap<String, String>,
    session_id: &str,
    resumed: bool,
) -> std::io::Result<()> {
    if !resume_enabled() {
        return Ok(());
    }
    if !valid_opencode_session_id(session_id) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "invalid OpenCode/Kilo managed session id",
        ));
    }
    let now = utc_now();
    let document = Map::from_iter([
        ("v".into(), json!(MANAGED_RECORD_VERSION)),
        ("kind".into(), json!("runtime_session")),
        ("transport".into(), json!(transport(runtime))),
        ("group_id".into(), json!(group_id)),
        ("actor_id".into(), json!(actor_id)),
        ("runtime".into(), json!(runtime_name(runtime))),
        ("workspace_path".into(), json!(workspace_path(cwd))),
        (
            "command_fingerprint".into(),
            json!(command_fingerprint(base_command)),
        ),
        ("model".into(), json!(model_from_command(base_command))),
        (
            "identity_fingerprint".into(),
            json!(identity_fingerprint(runtime, base_command, environment)),
        ),
        ("provider_session_id".into(), json!(session_id)),
        ("provider_thread_id".into(), json!("")),
        ("resume_command_hint".into(), json!("")),
        (
            "captured_from".into(),
            json!(format!(
                "{}_managed_session_{}",
                runtime_name(runtime),
                if resumed { "load" } else { "new" }
            )),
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

fn identity_fingerprint(
    runtime: ActorRuntime,
    command: &[String],
    environment: &BTreeMap<String, String>,
) -> String {
    cccc_core::codex_voice_settings::ResolvedAgentRuntime {
        runtime,
        runtime_mode: cccc_contracts::RuntimeMode::default(),
        command: command.to_vec(),
        environment: environment.clone(),
    }
    .identity_fingerprint()
}

pub(crate) fn valid_opencode_session_id(value: &str) -> bool {
    value.len() <= 128
        && value.starts_with("ses")
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}
