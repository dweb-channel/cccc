use super::*;
use cccc_core::context::{ContextDoc, ContextStore};
use cccc_core::trackers::{TaskSource, TrackerSource};
use serde_json::Map;

pub(super) fn load(home: &HomeLayout, group: &str) -> Result<ContextDoc, OpError> {
    ContextStore::new(home.clone())
        .and_then(|store| store.load(group))
        .map_err(OpError::io)
}

pub(super) fn linked<'a>(
    doc: &'a ContextDoc,
    provider: Provider,
    instance: &str,
    key: &str,
) -> Option<&'a Map<String, Value>> {
    doc.tasks.iter().find(|task| {
        task.get("source").is_some_and(|s| {
            s["kind"] == "tracker"
                && s["provider"] == provider.name()
                && s["instance"] == instance
                && s["key"] == key
        })
    })
}

fn request_id(provider: Provider, instance: &str, key: &str) -> String {
    format!("{}:{instance}:{key}", provider.name())
}

pub(super) fn existing(
    doc: &ContextDoc,
    provider: Provider,
    instance: &str,
    key: &str,
    by: &str,
) -> Result<Option<Map<String, Value>>, OpError> {
    let task = linked(doc, provider, instance, key);
    let reservation = request_id(provider, instance, key);
    let replay = doc.tasks.iter().find(|t| {
        t.get("created_by").and_then(Value::as_str) == Some(by)
            && t.get("client_request_id").and_then(Value::as_str) == Some(reservation.as_str())
    });
    if replay.is_some() && replay != task {
        return Err(OpError::new(
            "tracker_source_conflict",
            "The import request ID already belongs to another task",
        ));
    }
    task.map(|t| object(json!({"task_id":t.get("id"),"reused":true})))
        .transpose()
}

pub(super) fn refresh_target(
    home: &HomeLayout,
    request: &DaemonRequest,
) -> Result<(TrackerSource, String, u64), OpError> {
    let id = required_arg(request, "task_id")?;
    let rev = request
        .args
        .get("if_task_rev")
        .and_then(Value::as_u64)
        .ok_or_else(|| OpError::invalid("Pass the task's current if_task_rev"))?;
    let doc = load(home, &required_arg(request, "group_id")?)?;
    let task = doc
        .tasks
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(id.as_str()))
        .ok_or_else(|| OpError::new("task_not_found", "Task was not found"))?;
    let source = match task.get("source").and_then(|s| TaskSource::parse(s).ok()) {
        Some(TaskSource::Tracker(source)) => source,
        _ => return Err(OpError::invalid("This task has no issue source")),
    };
    // Check ordinary edit rights and the caller's revision BEFORE using the provider credential.
    sync(
        home,
        request,
        json!([{"op":"task.update","task_id":id,"if_task_rev":rev}]),
        true,
        None,
    )?;
    Ok((source, id, rev))
}

fn sync(
    home: &HomeLayout,
    request: &DaemonRequest,
    ops: Value,
    dry: bool,
    version: Option<String>,
) -> OpResult {
    let mut context_request = request.clone();
    context_request.op = "context_sync".into();
    context_request.args = object(
        json!({"group_id":required_arg(request,"group_id")?,"by":by(request),"ops":ops,"dry_run":dry}),
    )?;
    if let Some(version) = version {
        context_request
            .args
            .insert("if_version".into(), json!(version));
    }
    super::super::context::sync(home, &context_request)
}

pub(super) fn fields(
    doc: &ContextDoc,
    provider: Provider,
    instance: &str,
    issue: &TrackerIssue,
    original_title: &str,
) -> Value {
    let notes = if issue.body.is_empty() {
        issue.url.clone()
    } else {
        format!("{}\n\n{}", issue.body, issue.url)
    };
    let source = TrackerSource {
        provider,
        instance: instance.into(),
        key: issue.key.clone(),
        url: issue.url.clone(),
        title_at_import: original_title.into(),
        synced_at: cccc_contracts::utc_now(),
    };
    let mut fields = json!({
        "title": issue.title,
        "notes": notes,
        "priority": issue.priority,
        "source": TaskSource::Tracker(source),
    });
    if let Some(parent) = issue
        .parent
        .as_ref()
        .and_then(|key| linked(doc, provider, instance, key))
    {
        fields["parent_id"] = parent.get("id").cloned().unwrap_or_default();
    }
    fields
}

pub(super) fn import(
    home: &HomeLayout,
    request: &DaemonRequest,
    doc: &ContextDoc,
    provider: Provider,
    instance: &str,
    issue: &TrackerIssue,
) -> OpResult {
    let mut op = fields(doc, provider, instance, issue, &issue.title);
    op["op"] = json!("task.create");
    op["status"] = json!(issue.status);
    op["client_request_id"] = json!(request_id(provider, instance, &issue.key));
    let result = sync(
        home,
        request,
        json!([op]),
        false,
        Some(format!("ctxv:{}", doc.revision)),
    )?;
    let change = &result["changes"][0];
    let id = change["task_id"]
        .as_str()
        .ok_or_else(|| OpError::new("io_error", "Reload the board to confirm the imported task"))?;
    object(json!({"task_id":id,"reused":change["replayed"].as_bool().unwrap_or(false)}))
}

pub(super) fn refresh(
    home: &HomeLayout,
    request: &DaemonRequest,
    doc: &ContextDoc,
    id: &str,
    rev: u64,
    mut fields: Value,
    status: &str,
) -> OpResult {
    fields["op"] = json!("task.update");
    fields["task_id"] = json!(id);
    fields["if_task_rev"] = json!(rev);
    let mut ops = vec![fields];
    if doc
        .tasks
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(id))
        .and_then(|t| t.get("status"))
        != Some(&json!(status))
    {
        ops.push(json!({"op":"task.move","task_id":id,"status":status}));
    }
    sync(home, request, json!(ops), false, None)?;
    object(json!({"task_id":id}))
}
