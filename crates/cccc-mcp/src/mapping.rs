use serde_json::{Map, Value};

use crate::actions;
use crate::argument_normalization::{
    alias, default_new_message_mode, message_mode, normalize_message_author, normalize_recipients,
};

pub fn daemon_call(
    name: &str,
    mut args: Map<String, Value>,
) -> Result<(String, Map<String, Value>), String> {
    normalize_recipients(&mut args);
    let op = match name {
        "cccc_inbox_read" => "inbox_read",
        "cccc_connect" => {
            normalize_message_author(&mut args);
            "connect_catalog"
        }
        "cccc_message_history" => "message_history",
        "cccc_message_send" => {
            reject_reply_target(&mut args)?;
            crate::argument_normalization::check_recipients(&args)?;
            alias(&mut args, "idempotency_key", "client_id");
            normalize_message_author(&mut args);
            let default = default_new_message_mode(&args, false);
            let mode = message_mode(&mut args, default)?;
            args.insert("message_mode".into(), Value::String(mode));
            if connect_destination(&mut args)? {
                return Ok(("connect_send".into(), args));
            }
            if args
                .get("dst_group_id")
                .and_then(Value::as_str)
                .is_some_and(|value| !value.trim().is_empty())
            {
                "send_cross_group"
            } else {
                "send"
            }
        }
        "cccc_tracked_send" => {
            crate::argument_normalization::check_recipients(&args)?;
            normalize_message_author(&mut args);
            "tracked_send"
        }
        "cccc_message_reply" => {
            alias(&mut args, "event_id", "reply_to");
            alias(&mut args, "idempotency_key", "client_id");
            normalize_message_author(&mut args);
            let mode = message_mode(&mut args, "send")?;
            args.insert("message_mode".into(), Value::String(mode));
            crate::argument_normalization::check_recipients(&args)?;
            require_reply_target(&args)?;
            "reply"
        }
        "cccc_message_deliver" => {
            normalize_message_author(&mut args);
            "message_deliver"
        }
        "cccc_reply_request_cancel" => {
            normalize_message_author(&mut args);
            "reply_request_cancel"
        }
        "cccc_context_get" => {
            bound_context_page(&mut args);
            "context_get"
        }
        "cccc_context_sync" => "context_sync",
        "cccc_actor_avatar" => "actor_avatar_update",
        "cccc_capability_search" => "capability_search",
        "cccc_capability_state" => "capability_state",
        "cccc_capability_enable" => {
            alias(&mut args, "id", "capability_id");
            "capability_enable"
        }
        "cccc_capability_install" => "capability_install_target",
        "cccc_capability_import" => "capability_import",
        "cccc_capability_block" => {
            alias(&mut args, "id", "capability_id");
            "capability_block"
        }
        "cccc_capability_uninstall" => {
            alias(&mut args, "id", "capability_id");
            "capability_uninstall"
        }
        "cccc_group" => {
            let (op, mut args) = action(args, actions::group)?;
            if op == "group_set_state"
                && args.get("state").and_then(Value::as_str) == Some("stopped")
            {
                args.remove("state");
                return Ok(("group_stop".into(), args));
            }
            return Ok((op, args));
        }
        "cccc_actor" => return action(args, actions::actor),
        "cccc_actor_notes" => return action(args, actions::actor_notes),
        "cccc_coordination" => return context_action(args, "coordination"),
        "cccc_task" => return context_action(args, "task"),
        "cccc_tracker" => return action(args, actions::tracker),
        "cccc_backlog" => {
            let (op, mut args) = action(args, actions::backlog)?;
            // One entry is cut from the whole snapshot here (backlog_projection.rs);
            // the daemon reads the file as a whole.
            if op == "backlog_get" {
                args.remove("entry");
            }
            return Ok((op, args));
        }
        "cccc_agent_state" => return context_action(args, "agent_state"),
        "cccc_automation" => return action(args, actions::automation),
        "cccc_notify" => {
            // The tool's `actor_id` names the caller, as for every Actor tool, but a
            // stored notification would read it as its target, and the sender never
            // receives its own event. Resolve the caller into `by`; only
            // `target_actor_id` (or `to`) addresses someone.
            normalize_message_author(&mut args);
            args.remove("actor_id");
            // The tool promises an internal notification; IM visibility stays a
            // daemon producer's explicit choice.
            if args
                .get("im_visibility")
                .is_some_and(|value| !value.is_null() && value != "internal")
            {
                return Err("cccc_notify sends internal notifications; omit im_visibility".into());
            }
            return action(args, actions::notify);
        }
        "cccc_presentation" => return action(args, actions::presentation),
        "cccc_headless" => return action(args, actions::headless),
        "cccc_terminal" => {
            let (op, mut args) = action(args, actions::terminal)?;
            if op == "terminal_tail"
                && let Some(target) = args.remove("target_actor_id")
            {
                // The port has already bound the caller in `by`. The IPC actor_id
                // selects the terminal that caller wants to read.
                args.insert("actor_id".into(), target);
            }
            return Ok((op, args));
        }
        "cccc_debug" => return action(args, actions::debug),
        "cccc_im_bind" => "im_bind_chat",
        "cccc_runtime_wait_next_turn" => {
            // Browser delivery calls the daemon itself. A tool caller pulls.
            args.remove("transport");
            args.remove("resume_turn_id");
            "runtime_wait_next_turn"
        }
        "cccc_runtime_complete_turn" => "runtime_complete_turn",
        "cccc_voice_secretary_task" => "voice_secretary_task",
        _ => return Err(format!("tool is not a daemon operation: {name}")),
    };
    Ok((op.into(), args))
}

fn action(
    mut args: Map<String, Value>,
    resolve: fn(&str) -> Option<&'static str>,
) -> Result<(String, Map<String, Value>), String> {
    let name = args
        .remove("action")
        .and_then(|value| value.as_str().map(str::to_owned))
        .unwrap_or_else(|| "get".into());
    let op = resolve(&name).ok_or_else(|| format!("unsupported action: {name}"))?;
    Ok((op.into(), args))
}

fn context_action(
    mut args: Map<String, Value>,
    namespace: &str,
) -> Result<(String, Map<String, Value>), String> {
    let action_name = args
        .remove("action")
        .and_then(|value| value.as_str().map(str::to_owned))
        .unwrap_or_else(|| "get".into());
    if namespace == "task" {
        return task_action(args, &action_name);
    }
    if action_name == "get" || action_name == "list" {
        return Ok(("context_get".into(), args));
    }
    let op_name = match (namespace, action_name.as_str()) {
        ("coordination", "update_brief" | "brief") => "coordination.brief.update",
        ("agent_state", "update" | "clear") => {
            if action_name == "update" {
                "agent_state.update"
            } else {
                "agent_state.clear"
            }
        }
        _ => return Err(format!("unsupported {namespace} action: {action_name}")),
    };
    let group_id = args.get("group_id").cloned();
    let by = args.get("by").cloned();
    args.insert("op".into(), Value::String(op_name.into()));
    let mut request = Map::new();
    if let Some(value) = group_id {
        request.insert("group_id".into(), value);
    }
    if let Some(value) = by {
        request.insert("by".into(), value);
    }
    request.insert("ops".into(), Value::Array(vec![Value::Object(args)]));
    Ok(("context_sync".into(), request))
}

fn task_action(
    mut args: Map<String, Value>,
    action_name: &str,
) -> Result<(String, Map<String, Value>), String> {
    let group_id = args.remove("group_id");
    let by = args.remove("by");
    args.remove("actor_id");
    args.remove("include_archived");
    if matches!(action_name, "get" | "list") {
        let mut request = Map::new();
        if let Some(value) = group_id {
            request.insert("group_id".into(), value);
        }
        let task_id = match args.remove("task_id") {
            None | Some(Value::Null) => None,
            Some(Value::String(value)) if value.trim().is_empty() => None,
            Some(Value::String(value)) => Some(value),
            Some(_) => return Err("invalid_args: task_id must be a string".into()),
        };
        if let Some(task_id) = task_id {
            request.insert("task_id".into(), Value::String(task_id));
        } else {
            // Status, paging and the counts are applied to the summary rows (task_summary.rs);
            // the daemon filters by text, assignee and attention.
            for key in ["query", "assignee", "attention"] {
                if let Some(value) = args.remove(key) {
                    request.insert(key.into(), value);
                }
            }
        }
        return Ok(("task_list".into(), request));
    }
    let mut operations = Vec::new();
    match action_name {
        "create" => {
            if let Some(value) = args.remove("type") {
                args.insert("task_type".into(), value);
            }
            retain_fields(
                &mut args,
                &[
                    "title",
                    "outcome",
                    "status",
                    "parent_id",
                    "assignee",
                    "priority",
                    "blocked_by",
                    "waiting_on",
                    "handoff_to",
                    "task_type",
                    "notes",
                    "checklist",
                    "if_task_rev",
                    "client_request_id",
                    "parent_ref",
                    "blocked_by_refs",
                    "source",
                ],
            );
            args.insert("op".into(), Value::String("task.create".into()));
            operations.push(Value::Object(args));
        }
        "update" => {
            if let Some(value) = args.remove("type") {
                args.insert("task_type".into(), value);
            }
            let status = args.remove("status");
            let guard = args.get("if_task_rev").cloned();
            let task_id = args.get("task_id").cloned();
            retain_fields(
                &mut args,
                &[
                    "task_id",
                    "title",
                    "outcome",
                    "parent_id",
                    "assignee",
                    "priority",
                    "blocked_by",
                    "waiting_on",
                    "handoff_to",
                    "task_type",
                    "notes",
                    "checklist",
                    "if_task_rev",
                    "source",
                ],
            );
            let has_patch = args
                .keys()
                .any(|key| !matches!(key.as_str(), "task_id" | "if_task_rev"));
            if has_patch || status.is_none() {
                args.insert("op".into(), Value::String("task.update".into()));
                operations.push(Value::Object(args));
            }
            if let Some(status) = status {
                let mut movement = Map::new();
                movement.insert("op".into(), Value::String("task.move".into()));
                if let Some(task_id) = task_id {
                    movement.insert("task_id".into(), task_id);
                }
                movement.insert("status".into(), status);
                if operations.is_empty()
                    && let Some(guard) = guard
                {
                    movement.insert("if_task_rev".into(), guard);
                }
                operations.push(Value::Object(movement));
            }
        }
        "move" | "restore" | "delete" => {
            retain_fields(
                &mut args,
                if action_name == "move" {
                    &["task_id", "status", "if_task_rev"]
                } else {
                    &["task_id", "if_task_rev"]
                },
            );
            args.insert(
                "op".into(),
                Value::String(
                    match action_name {
                        "move" => "task.move",
                        "restore" => "task.restore",
                        _ => "task.delete",
                    }
                    .into(),
                ),
            );
            operations.push(Value::Object(args));
        }
        _ => return Err(format!("unsupported task action: {action_name}")),
    }
    let mut request = Map::new();
    if let Some(value) = group_id {
        request.insert("group_id".into(), value);
    }
    if let Some(value) = by {
        request.insert("by".into(), value);
    }
    request.insert("ops".into(), Value::Array(operations));
    Ok(("context_sync".into(), request))
}

/// An Actor's context read is paged: at most 100 tasks and 256 KiB per answer
/// (a caller may ask for less). Large groups otherwise return megabytes that
/// providers reject, and the turn retries the same oversized read.
const CONTEXT_PAGE_LIMIT: u64 = 100;
const CONTEXT_PAGE_MAX_BYTES: u64 = 256 * 1024;

fn bound_context_page(args: &mut Map<String, Value>) {
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(CONTEXT_PAGE_LIMIT)
        .clamp(1, CONTEXT_PAGE_LIMIT);
    let max_bytes = args
        .get("max_bytes")
        .and_then(Value::as_u64)
        .unwrap_or(CONTEXT_PAGE_MAX_BYTES)
        .clamp(4096, CONTEXT_PAGE_MAX_BYTES);
    args.insert("limit".into(), Value::from(limit));
    args.insert("max_bytes".into(), Value::from(max_bytes));
    args.entry("include_archived").or_insert(Value::Bool(false));
}

fn retain_fields(args: &mut Map<String, Value>, allowed: &[&str]) {
    args.retain(|key, _| allowed.contains(&key.as_str()));
}

/// A send starts a new message. Answering an existing event belongs to
/// cccc_message_reply: routing a target through send used to drop an explicit
/// mode, so a request for a reply went out as a plain message.
fn reject_reply_target(args: &mut Map<String, Value>) -> Result<(), String> {
    for key in ["event_id", "reply_to"] {
        let blank = match args.get(key) {
            None => continue,
            Some(Value::Null) => true,
            Some(Value::String(value)) => value.trim().is_empty(),
            Some(_) => false,
        };
        if !blank {
            return Err("invalid_args: cccc_message_send starts a new message; to answer an existing event, use cccc_message_reply with its event_id".into());
        }
        args.remove(key);
    }
    Ok(())
}

/// A reply answers an existing event: without its `event_id` there is nothing
/// to answer, and the daemon would refuse it. Fail here, before any dispatch,
/// with the tool name the caller used.
fn require_reply_target(args: &Map<String, Value>) -> Result<(), String> {
    let target = args
        .get("reply_to")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty());
    match target {
        Some(_) => Ok(()),
        None => Err(
            "invalid_args: cccc_message_reply requires event_id of the message to answer".into(),
        ),
    }
}

/// Qualified remote routes are selected before any legacy/local Group lookup.
pub(crate) fn connect_destination(args: &mut Map<String, Value>) -> Result<bool, String> {
    let Some(instance) = args.remove("dst_instance_id") else {
        return Ok(false);
    };
    let instance = instance
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or("dst_instance_id must be a nonempty instance ID")?;
    let target = args
        .remove("dst_group_id")
        .and_then(|value| value.as_str().map(str::to_owned))
        .filter(|value| !value.trim().is_empty())
        .ok_or("dst_group_id is required with dst_instance_id")?;
    args.insert("instance_id".into(), Value::String(instance.into()));
    args.insert("target_group_id".into(), Value::String(target));
    if let Some(key) = args.remove("idempotency_key") {
        args.entry("client_id").or_insert(key);
    }
    args.entry("client_id")
        .or_insert_with(|| Value::String(uuid::Uuid::new_v4().to_string()));
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::daemon_call;

    use serde_json::json;

    #[test]
    fn group_set_state_stopped_uses_the_stop_operation_with_authority_intact() {
        let input = json!({"action":"set_state", "state":"stopped", "group_id":"g", "by":"foreman", "_cccc_native_source_binding":{"revision":7}});
        let (op, args) = daemon_call(
            "cccc_group",
            input.as_object().expect("Group arguments").clone(),
        )
        .expect("Group mapping");
        assert_eq!(op, "group_stop");
        assert!(!args.contains_key("state"));
        assert_eq!(args["by"], "foreman");
        assert_eq!(args["group_id"], "g");
        assert_eq!(args["_cccc_native_source_binding"]["revision"], 7);
    }

    #[test]
    fn advertised_daemon_tool_actions_have_executable_mappings() {
        let mut failures = Vec::new();
        for tool in crate::tools::catalog() {
            let Some(name) = tool["name"].as_str() else {
                continue;
            };
            let Some(actions) = tool["inputSchema"]["properties"]["action"]["enum"].as_array()
            else {
                continue;
            };
            for action in actions {
                let args = json!({"action":action,"group_id":"g_fixture","by":"lead","task_id":"T001", "title":"fixture", "summary":"fixture"}).as_object().cloned().expect("args");
                if let Err(error) = daemon_call(name, args)
                    && !error.starts_with("tool is not a daemon operation:")
                {
                    failures.push(format!("{name} {action}: {error}"));
                }
            }
        }
        assert!(
            failures.is_empty(),
            "unmapped advertised actions: {failures:#?}"
        );
    }

    #[test]
    fn terminal_actions_select_the_daemon_operation_and_target() {
        for (input, expected_op, actor, by, removed) in [
            (
                json!({"action":"tail","group_id":"g_test","by":"lead","actor_id":"lead","target_actor_id":"worker"}),
                "terminal_tail",
                "worker",
                Some("lead"),
                "target_actor_id",
            ),
            (
                json!({"action":"resize","group_id":"g_test","actor_id":"peer1","target_actor_id":"peer2"}),
                "term_resize",
                "peer1",
                None,
                "action",
            ),
        ] {
            let (op, args) = daemon_call(
                "cccc_terminal",
                input.as_object().expect("terminal arguments").clone(),
            )
            .expect("mapped terminal action");
            assert_eq!(op, expected_op, "{input}");
            assert_eq!(args["actor_id"], actor, "{input}");
            if let Some(by) = by {
                assert_eq!(args["by"], by, "{input}");
            }
            assert!(!args.contains_key(removed), "{input}");
        }
    }

    #[test]
    fn message_with_destination_group_maps_to_cross_group_send() {
        let args = json!({
            "group_id":"g_source","dst_group_id":"g_destination",
            "actor_id":"backend","text":"review","to":["peer1"]
        })
        .as_object()
        .cloned()
        .expect("args");
        let (op, args) = daemon_call("cccc_message_send", args).expect("mapping");
        assert_eq!(op, "send_cross_group");
        assert_eq!(args["by"], "backend");
    }

    #[test]
    fn mail_reply_forwards_the_target_author_and_mode() {
        let args = json!({"group_id":"g_test","actor_id":"backend","text":"done","event_id":"event-1","mode":"mail"});
        let (op, args) = daemon_call(
            "cccc_message_reply",
            args.as_object().expect("reply arguments").clone(),
        )
        .expect("mail reply");
        assert_eq!(op, "reply");
        assert_eq!(args["reply_to"], "event-1");
        assert_eq!(args["message_mode"], "mail");
        assert_eq!(args["by"], "backend");
        assert!(!args.contains_key("mode"));
    }

    #[test]
    fn task_writes_project_public_fields_into_ordered_context_operations() {
        let source = json!({"scope_key":"s_1","path":"BACKLOG.md","entry_id":"0123456789ab"});
        for (case, input, expected_ops) in [
            (
                "create normalizes type",
                json!({"action":"create","group_id":"g_test","actor_id":"peer","by":"peer","title":"typed","type":"optimization"}),
                json!([{"op":"task.create","title":"typed","task_type":"optimization"}]),
            ),
            (
                "update then move",
                json!({"action":"update","group_id":"g_test","actor_id":"peer","by":"peer","task_id":"T001","notes":"done","status":"active"}),
                json!([{"op":"task.update","task_id":"T001","notes":"done"},{"op":"task.move","task_id":"T001","status":"active"}]),
            ),
            (
                "caller-supplied IDs and refs",
                json!({"action":"create","group_id":"g_test","actor_id":"lead","by":"lead","title":"publish","client_request_id":"publish","parent_ref":"release","blocked_by_refs":["build"]}),
                json!([{"op":"task.create","title":"publish","client_request_id":"publish","parent_ref":"release","blocked_by_refs":["build"]}]),
            ),
            (
                "create links backlog",
                json!({"action":"create","group_id":"g_test","by":"lead","title":"t","source":source}),
                json!([{"op":"task.create","title":"t","source":source}]),
            ),
            (
                "archive keeps update source",
                json!({"action":"update","group_id":"g_test","by":"lead","task_id":"T1","source":source,"status":"archived"}),
                json!([{"op":"task.update","task_id":"T1","source":source},{"op":"task.move","task_id":"T1","status":"archived"}]),
            ),
        ] {
            let (op, args) = daemon_call(
                "cccc_task",
                input.as_object().expect("task arguments").clone(),
            )
            .expect("task mapping");
            assert_eq!(op, "context_sync", "{case}");
            assert_eq!(args["group_id"], input["group_id"], "{case}");
            assert_eq!(args["by"], input["by"], "{case}");
            assert_eq!(args["ops"], expected_ops, "{case}");
        }
    }

    #[test]
    fn tracker_actions_pass_the_bound_group_and_do_not_offer_credentials() {
        for action in ["list", "import", "refresh"] {
            let mut args = json!({"group_id":"g_test","by":"peer","action":action,"key":"ENG-42"})
                .as_object()
                .expect("args")
                .clone();
            let (op, mapped) = daemon_call("cccc_tracker", args.clone()).expect("tracker");
            assert_eq!(op, format!("tracker_{action}"));
            args.remove("action");
            assert_eq!(mapped, args);
        }
        assert!(
            daemon_call(
                "cccc_tracker",
                json!({"action":"settings_set"})
                    .as_object()
                    .expect("args")
                    .clone()
            )
            .is_err()
        );
    }

    #[test]
    fn backlog_actions_map_to_daemon_operations_and_reads_send_no_entry() {
        for (action, expected) in [
            ("get", "backlog_get"),
            ("use", "backlog_use"),
            ("create", "backlog_create"),
            ("exclude", "backlog_exclude"),
            ("add", "backlog_add"),
            ("edit", "backlog_edit"),
            ("move", "backlog_move"),
            ("close", "backlog_close"),
            ("promote", "backlog_promote"),
        ] {
            let args = json!({
                "action":action,"group_id":"g_test","by":"lead",
                "entry":{"id":"0123456789ab"},"if_file_sha256":"a"
            })
            .as_object()
            .cloned()
            .expect("args");
            let (op, args) = daemon_call("cccc_backlog", args).expect(action);
            assert_eq!(op, expected);
            assert!(args.get("action").is_none());
            assert_eq!(args.contains_key("entry"), action != "get", "{action}");
        }
        let (op, _) = daemon_call(
            "cccc_backlog",
            json!({"group_id":"g_test"})
                .as_object()
                .cloned()
                .expect("args"),
        )
        .expect("default action");
        assert_eq!(op, "backlog_get");
        let error = daemon_call(
            "cccc_backlog",
            json!({"action":"delete","group_id":"g_test"})
                .as_object()
                .cloned()
                .expect("args"),
        )
        .expect_err("unsupported");
        assert!(error.contains("delete"), "{error}");
    }

    #[test]
    fn message_reply_requires_the_event_it_answers() {
        for missing in [
            json!({"group_id":"g_test","actor_id":"backend","text":"done"}),
            json!({"group_id":"g_test","actor_id":"backend","text":"done","event_id":"  "}),
            json!({"group_id":"g_test","actor_id":"backend","text":"done","reply_to":null}),
            json!({"group_id":"g_test","actor_id":"backend","text":"done","event_id":7}),
        ] {
            let error = daemon_call(
                "cccc_message_reply",
                missing.as_object().expect("args").clone(),
            )
            .expect_err("a reply needs the event it answers");
            assert!(error.contains("event_id"), "{error}");
        }
        // Either spelling of the target is accepted.
        for target in [json!({"event_id":"event-1"}), json!({"reply_to":"event-1"})] {
            let mut args = json!({"group_id":"g_test","actor_id":"backend","text":"done"})
                .as_object()
                .expect("args")
                .clone();
            args.extend(target.as_object().expect("target").clone());
            let (op, args) = daemon_call("cccc_message_reply", args).expect("reply");
            assert_eq!(op, "reply");
            assert_eq!(args["reply_to"], "event-1");
        }
    }

    #[test]
    fn message_send_refuses_a_blank_recipient_instead_of_defaulting() {
        for to in [
            json!(""),
            json!("   "),
            json!(["peer", ""]),
            json!([" "]),
            json!(7),
        ] {
            let args =
                json!({"group_id":"g_test","actor_id":"backend","to":to,"text":"hi","mode":"send"})
                    .as_object()
                    .expect("args")
                    .clone();
            let error = daemon_call("cccc_message_send", args).expect_err("blank to");
            assert!(error.contains("invalid_recipient"), "{error}");
        }
        // An omitted `to` still reaches the daemon default recipient.
        let args = json!({"group_id":"g_test","actor_id":"backend","text":"hi","mode":"send"})
            .as_object()
            .expect("args")
            .clone();
        let (op, _) = daemon_call("cccc_message_send", args).expect("omitted to defaults");
        assert_eq!(op, "send");
        // Tracked sends carry the same recipient rule.
        let args =
            json!({"group_id":"g_test","actor_id":"backend","title":"t","to":"","text":"hi"})
                .as_object()
                .expect("args")
                .clone();
        let error = daemon_call("cccc_tracked_send", args).expect_err("blank to");
        assert!(error.contains("invalid_recipient"), "{error}");
    }
}
