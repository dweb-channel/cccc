use cccc_contracts::utc_now;
use chrono::{DateTime, SecondsFormat, Utc};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::io;

use super::model::ContextDoc;

// #region task-values
const TASK_STATUSES: &[&str] = &["planned", "active", "done", "archived"];
const TASK_TYPES: &[&str] = &["free", "standard", "optimization"];
const WAITING_ON: &[&str] = &["none", "user", "actor", "external"];
// #endregion task-values
/// The digest of the title a task was created with under a `client_request_id`. A retry is
/// compared with it rather than with the title, which can be edited later; a digest keeps no
/// copy of the first title once the task is renamed.
const REQUEST_TITLE_SHA256: &str = "client_request_title_sha256";

/// Claim fields are written only by `task.claim`/`task.release`; a create or
/// update carrying them writes nothing, so a claim cannot be forged.
/// `claim_expires_at` is legacy: claims no longer expire, but the field is
/// still stripped and cleared so old state cannot resurface.
const CLAIM_FIELDS: &[&str] = &["claimed_by", "claimed_at", "claim_expires_at"];

/// The task a `task.create` names: the one it created, or the one the same
/// caller already created under the same `client_request_id` (`replayed`).
pub(super) struct CreatedTask {
    pub(super) task_id: String,
    pub(super) replayed: bool,
}

pub(super) fn create(
    doc: &mut ContextDoc,
    op: &Map<String, Value>,
    by: &str,
) -> io::Result<CreatedTask> {
    let client_request_id = nullable_id(op, "client_request_id")?;
    if let Some(request_id) = client_request_id.as_deref()
        && let Some(task) = requested(doc, request_id, by)
    {
        let task_id = task
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        // A retry repeats its title. Another title means the id was reused for a new task,
        // and answering with the old one would let the caller go on to edit the wrong task.
        if !repeats_request(task, op)? {
            let title = task.get("title").and_then(Value::as_str).unwrap_or("");
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!(
                    "client_request_id {request_id} already names {task_id} (\"{title}\"); \
                     give a new task its own client_request_id"
                ),
            ));
        }
        return Ok(CreatedTask {
            task_id,
            replayed: true,
        });
    }
    let title = required(op, "title")?.trim().to_owned();
    validate_source(op)?;
    let parent = match (
        nullable_id(op, "parent_id")?,
        nullable_id(op, "parent_ref")?,
    ) {
        (Some(_), Some(_)) => {
            return Err(io::Error::other(
                "task.create takes parent_id or parent_ref, not both",
            ));
        }
        (Some(id), None) => {
            find(doc, &id)?;
            Some(id)
        }
        (None, Some(reference)) => Some(referenced_task(doc, &reference, by)?),
        (None, None) => None,
    };
    let blocked_by = blocked_by_with_refs(doc, op, by)?;
    let status = enum_value(op, "status", TASK_STATUSES)?.unwrap_or("planned");
    let task_type = enum_value(op, "task_type", TASK_TYPES)?.unwrap_or(if parent.is_none() {
        "standard"
    } else {
        "free"
    });
    let waiting_on = enum_value(op, "waiting_on", WAITING_ON)?;
    let mut task = op.clone();
    for key in [
        "op",
        "if_task_rev",
        "rev",
        "parent_ref",
        "blocked_by_refs",
        "ever_executed",
        "open_blocked_by",
        REQUEST_TITLE_SHA256,
    ]
    .into_iter()
    .chain(CLAIM_FIELDS.iter().copied())
    {
        task.remove(key);
    }
    let number = doc
        .task_id_high_water
        .max(maximum_task_number(&doc.tasks))
        .checked_add(1)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "task number exhausted"))?;
    let task_id = format!("T{number:03}");
    task.insert("id".into(), Value::String(task_id.clone()));
    task.insert("title".into(), Value::String(title.clone()));
    task.insert("status".into(), Value::String(status.into()));
    mark_executed(&mut task);
    task.insert("task_type".into(), Value::String(task_type.into()));
    match parent {
        Some(parent_id) => task.insert("parent_id".into(), Value::String(parent_id)),
        None => task.remove("parent_id"),
    };
    if let Some(value) = blocked_by {
        task.insert("blocked_by".into(), value);
    }
    if let Some(request_id) = client_request_id {
        task.insert("client_request_id".into(), Value::String(request_id));
        task.insert(
            REQUEST_TITLE_SHA256.into(),
            Value::String(title_sha256(&title)),
        );
    } else {
        task.remove("client_request_id");
    }
    if let Some(value) = waiting_on {
        task.insert("waiting_on".into(), Value::String(value.into()));
    }
    task.insert("created_by".into(), Value::String(by.into()));
    task.insert("created_at".into(), Value::String(utc_now()));
    task.insert("updated_at".into(), Value::String(utc_now()));
    doc.tasks.push(task);
    doc.task_id_high_water = number;
    Ok(CreatedTask {
        task_id,
        replayed: false,
    })
}

fn title_sha256(title: &str) -> String {
    format!("{:x}", Sha256::digest(title.trim().as_bytes()))
}

/// Whether a create repeats the one that made `task`: the same title, both trimmed, as the
/// task was created with. A task created before that title was kept is compared with its
/// current title. A create that leaves the title out repeats any; one that gives a title
/// must give a valid one.
fn repeats_request(task: &Map<String, Value>, op: &Map<String, Value>) -> io::Result<bool> {
    if !op.contains_key("title") {
        return Ok(true);
    }
    let title = required(op, "title")?;
    let repeats = match task.get(REQUEST_TITLE_SHA256).and_then(Value::as_str) {
        Some(first) => title_sha256(title) == first,
        None => Some(title.trim()) == task.get("title").and_then(Value::as_str).map(str::trim),
    };
    Ok(repeats)
}

/// The task `by` created under `client_request_id`, if any.
fn requested<'a>(
    doc: &'a ContextDoc,
    request_id: &str,
    by: &str,
) -> Option<&'a Map<String, Value>> {
    if request_id.is_empty() {
        return None;
    }
    doc.tasks.iter().find(|task| {
        task.get("client_request_id").and_then(Value::as_str) == Some(request_id)
            && task.get("created_by").and_then(Value::as_str) == Some(by)
    })
}

fn requested_task(doc: &ContextDoc, request_id: &str, by: &str) -> Option<String> {
    requested(doc, request_id, by)
        .and_then(|task| task.get("id").and_then(Value::as_str))
        .map(str::to_owned)
}

/// A `parent_ref` or `blocked_by_refs` entry: the `client_request_id` of a task
/// the same caller created, earlier in this batch or before it.
fn referenced_task(doc: &ContextDoc, reference: &str, by: &str) -> io::Result<String> {
    requested_task(doc, reference, by).ok_or_else(|| {
        io::Error::other(format!(
            "task ref {reference} names no task created by {by}"
        ))
    })
}

/// `blocked_by` with each `blocked_by_refs` entry resolved and appended.
fn blocked_by_with_refs(
    doc: &ContextDoc,
    op: &Map<String, Value>,
    by: &str,
) -> io::Result<Option<Value>> {
    let Some(references) = op.get("blocked_by_refs") else {
        return Ok(None);
    };
    let references = references
        .as_array()
        .filter(|items| items.iter().all(Value::is_string))
        .ok_or_else(|| io::Error::other("blocked_by_refs must be an array of strings"))?;
    let mut blocked_by = match op.get("blocked_by") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => items.clone(),
        Some(_) => {
            return Err(io::Error::other(
                "blocked_by must be an array when blocked_by_refs is given",
            ));
        }
    };
    for reference in references.iter().filter_map(Value::as_str) {
        let task_id = Value::String(referenced_task(doc, reference.trim(), by)?);
        if !blocked_by.contains(&task_id) {
            blocked_by.push(task_id);
        }
    }
    Ok(Some(Value::Array(blocked_by)))
}

pub(super) fn update(doc: &mut ContextDoc, op: &Map<String, Value>) -> io::Result<()> {
    validate_source(op)?;
    let task_id = required(op, "task_id")?.trim().to_owned();
    find(doc, &task_id)?;
    let title = op
        .get("title")
        .map(|_| required(op, "title").map(|value| value.trim().to_owned()))
        .transpose()?;
    let parent = op
        .contains_key("parent_id")
        .then(|| nullable_id(op, "parent_id"))
        .transpose()?;
    if let Some(Some(parent_id)) = parent.as_ref() {
        find(doc, parent_id)?;
        if creates_parent_cycle(doc, &task_id, parent_id) {
            return Err(io::Error::other("task parent would create a cycle"));
        }
    }
    let waiting_on = enum_value(op, "waiting_on", WAITING_ON)?;
    let task_type = enum_value(op, "task_type", TASK_TYPES)?;
    let task = find_mut(doc, &task_id)?;
    let allowed = [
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
        "source",
    ];
    for key in allowed {
        if let Some(value) = op.get(key) {
            task.insert(key.into(), value.clone());
        }
    }
    // Reassigning the task away from the claim holder ends their claim, so
    // the new assignee can claim it. Round-tripping the holder as assignee,
    // or an update that does not touch assignee, keeps the claim.
    if op.contains_key("assignee") {
        let assignee = task
            .get("assignee")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|assignee| !assignee.is_empty());
        if task.get("claimed_by").and_then(Value::as_str) != assignee {
            clear_claim(task);
        }
    }
    if let Some(value) = title {
        task.insert("title".into(), Value::String(value));
    }
    if let Some(parent) = parent {
        match parent {
            Some(parent_id) => task.insert("parent_id".into(), Value::String(parent_id)),
            None => task.remove("parent_id"),
        };
    }
    if let Some(value) = waiting_on {
        task.insert("waiting_on".into(), Value::String(value.into()));
    }
    if let Some(value) = task_type {
        task.insert("task_type".into(), Value::String(value.into()));
    }
    task.insert("updated_at".into(), Value::String(utc_now()));
    Ok(())
}

pub(super) fn move_task(doc: &mut ContextDoc, op: &Map<String, Value>) -> io::Result<()> {
    let unexpected = op
        .keys()
        .filter(|key| !matches!(key.as_str(), "op" | "task_id" | "status" | "if_task_rev"))
        .cloned()
        .collect::<Vec<_>>();
    if !unexpected.is_empty() {
        return Err(io::Error::other(format!(
            "task.move only accepts task_id and status: {}",
            unexpected.join(", ")
        )));
    }
    let task_id = required(op, "task_id")?;
    let status = enum_value(op, "status", TASK_STATUSES)?
        .ok_or_else(|| io::Error::other("status is required"))?;
    let task = find_mut(doc, task_id)?;
    mark_executed(task);
    let previous = task
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("planned")
        .to_owned();
    if previous == status {
        mark_executed(task);
        return Ok(());
    }
    if status == "archived" {
        task.insert("archived_from".into(), Value::String(previous));
    } else {
        task.remove("archived_from");
    }
    if matches!(status, "done" | "archived") {
        // Finished work holds no claim; whoever reopens it claims it afresh.
        clear_claim(task);
    }
    task.insert("status".into(), Value::String(status.into()));
    mark_executed(task);
    task.insert("updated_at".into(), Value::String(utc_now()));
    Ok(())
}

pub(super) fn claim(doc: &mut ContextDoc, op: &Map<String, Value>, by: &str) -> io::Result<()> {
    claim_at(doc, op, by, Utc::now())
}

/// Take the execution claim on a task. While an actor holds the claim,
/// another actor's claim fails naming the holder, so two agents cannot
/// silently take the same task. A claim has no built-in expiry — how long
/// is too long is each user's call, expressed with their own scheduled
/// rules — and lasts until it is released, the task is finished or
/// reassigned away from the holder, the holder leaves the group, or the
/// foreman/user force-releases it. The holder claiming again is a harmless
/// no-op that refreshes `claimed_at`. Claiming is advisory for existing
/// flows (update/move without a claim keep working), but enforced among
/// claimants. Runs under the context store's exclusive lock, so the check
/// and the write are atomic against other writers.
fn claim_at(
    doc: &mut ContextDoc,
    op: &Map<String, Value>,
    by: &str,
    now: DateTime<Utc>,
) -> io::Result<()> {
    let unexpected = op
        .keys()
        .filter(|key| !matches!(key.as_str(), "op" | "task_id" | "if_task_rev"))
        .cloned()
        .collect::<Vec<_>>();
    if !unexpected.is_empty() {
        return Err(io::Error::other(format!(
            "task.claim only accepts task_id: {}",
            unexpected.join(", ")
        )));
    }
    let task_id = required(op, "task_id")?.trim().to_owned();
    let task = find_mut(doc, &task_id)?;
    if !matches!(
        task.get("status").and_then(Value::as_str),
        Some("planned" | "active")
    ) {
        return Err(io::Error::other(
            "task.claim requires a planned or active task",
        ));
    }
    if let Some(holder) = task
        .get("claimed_by")
        .and_then(Value::as_str)
        .filter(|holder| !holder.trim().is_empty())
        && holder != by
    {
        return Err(io::Error::other(format!(
            "task {task_id} is claimed by {holder}; \
             ask them to release it, or have the foreman reassign or force-release it"
        )));
    }
    task.insert("claimed_by".into(), Value::String(by.into()));
    task.insert("claimed_at".into(), Value::String(format_ts(now)));
    // An unowned task the claimant takes up becomes theirs to answer for,
    // matching the existing peer claim-by-assigning-itself rule.
    if task
        .get("assignee")
        .and_then(Value::as_str)
        .is_none_or(|assignee| assignee.trim().is_empty())
    {
        task.insert("assignee".into(), Value::String(by.into()));
    }
    task.insert("updated_at".into(), Value::String(format_ts(now)));
    Ok(())
}

pub(super) fn release(doc: &mut ContextDoc, op: &Map<String, Value>, by: &str) -> io::Result<()> {
    let unexpected = op
        .keys()
        .filter(|key| !matches!(key.as_str(), "op" | "task_id" | "force" | "if_task_rev"))
        .cloned()
        .collect::<Vec<_>>();
    if !unexpected.is_empty() {
        return Err(io::Error::other(format!(
            "task.release only accepts task_id and force: {}",
            unexpected.join(", ")
        )));
    }
    let force = match op.get("force") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(value)) => *value,
        Some(_) => return Err(io::Error::other("force must be a boolean")),
    };
    let task_id = required(op, "task_id")?.trim().to_owned();
    let task = find_mut(doc, &task_id)?;
    // Releasing an unclaimed task is a no-op, so cleanup paths can call it
    // without first reading the task. Only the holder releases their own
    // claim; `force` (foreman/user, enforced by the daemon) clears another's.
    if let Some(holder) = task.get("claimed_by").and_then(Value::as_str)
        && holder != by
        && !force
    {
        return Err(io::Error::other(format!(
            "task {task_id} is claimed by {holder}; only the holder can release it"
        )));
    }
    clear_claim(task);
    task.insert("updated_at".into(), Value::String(utc_now()));
    Ok(())
}

fn clear_claim(task: &mut Map<String, Value>) {
    for field in CLAIM_FIELDS {
        task.remove(*field);
    }
}

fn format_ts(value: DateTime<Utc>) -> String {
    value.to_rfc3339_opts(SecondsFormat::Micros, true)
}

pub(super) fn restore(doc: &mut ContextDoc, op: &Map<String, Value>) -> io::Result<()> {
    let task = find_mut(doc, required(op, "task_id")?)?;
    if task.get("status").and_then(Value::as_str) != Some("archived") {
        return Err(io::Error::other("task.restore requires an archived task"));
    }
    let restored = task
        .remove("archived_from")
        .and_then(|value| value.as_str().map(str::to_owned))
        .filter(|status| TASK_STATUSES.contains(&status.as_str()) && status != "archived")
        .unwrap_or_else(|| "planned".into());
    task.insert("status".into(), Value::String(restored));
    mark_executed(task);
    task.insert("updated_at".into(), Value::String(utc_now()));
    Ok(())
}

pub(super) fn delete(doc: &mut ContextDoc, op: &Map<String, Value>) -> io::Result<()> {
    let id = required(op, "task_id")?;
    find(doc, id)?;
    let removing = doc.task_subtree_ids(id);
    if let Some(task) = doc.tasks.iter().find(|task| {
        task.get("id")
            .and_then(Value::as_str)
            .is_some_and(|task_id| removing.iter().any(|candidate| candidate == task_id))
            && !task_is_unexecuted(task)
    }) {
        let task_id = task.get("id").and_then(Value::as_str).unwrap_or(id);
        return Err(io::Error::other(format!(
            "task.delete preserves execution history at {task_id}"
        )));
    }
    doc.tasks.retain(|task| {
        task.get("id")
            .and_then(Value::as_str)
            .is_none_or(|task_id| !removing.iter().any(|candidate| candidate == task_id))
    });
    Ok(())
}

pub(super) fn maximum_task_number(tasks: &[Map<String, Value>]) -> u64 {
    tasks
        .iter()
        .filter_map(|task| task.get("id").and_then(Value::as_str))
        .filter_map(|id| id.strip_prefix('T'))
        .filter_map(|number| number.parse::<u64>().ok())
        .max()
        .unwrap_or(0)
}

/// Whether deleting this task can preserve all known execution history.
pub fn task_is_unexecuted(task: &Map<String, Value>) -> bool {
    if task.get("ever_executed").and_then(Value::as_bool) == Some(true) {
        return false;
    }
    match task
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("planned")
    {
        "planned" => true,
        "archived" => task
            .get("archived_from")
            .and_then(Value::as_str)
            .is_none_or(|status| status.is_empty() || status == "planned"),
        _ => false,
    }
}

fn mark_executed(task: &mut Map<String, Value>) {
    if matches!(
        task.get("status").and_then(Value::as_str),
        Some("active" | "done")
    ) || (task.get("status").and_then(Value::as_str) == Some("archived")
        && matches!(
            task.get("archived_from").and_then(Value::as_str),
            Some("active" | "done")
        ))
    {
        task.insert("ever_executed".into(), Value::Bool(true));
    }
}

fn validate_source(op: &Map<String, Value>) -> io::Result<()> {
    if let Some(value) = op.get("source").filter(|value| !value.is_null()) {
        cccc_contracts::task_source::TaskSource::parse(value)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?;
    }
    Ok(())
}

fn creates_parent_cycle(doc: &ContextDoc, task_id: &str, parent_id: &str) -> bool {
    let mut cursor = Some(parent_id);
    let mut seen = std::collections::BTreeSet::new();
    while let Some(current) = cursor {
        if current == task_id || !seen.insert(current.to_owned()) {
            return true;
        }
        cursor = doc
            .tasks
            .iter()
            .find(|task| task.get("id").and_then(Value::as_str) == Some(current))
            .and_then(|task| task.get("parent_id"))
            .and_then(Value::as_str)
            .filter(|value| !value.trim().is_empty());
    }
    false
}

fn find<'a>(doc: &'a ContextDoc, id: &str) -> io::Result<&'a Map<String, Value>> {
    doc.tasks
        .iter()
        .find(|task| task.get("id").and_then(Value::as_str) == Some(id))
        .ok_or_else(|| io::Error::other(format!("task not found: {id}")))
}

fn find_mut<'a>(doc: &'a mut ContextDoc, id: &str) -> io::Result<&'a mut Map<String, Value>> {
    doc.tasks
        .iter_mut()
        .find(|task| task.get("id").and_then(Value::as_str) == Some(id))
        .ok_or_else(|| io::Error::other(format!("task not found: {id}")))
}

fn required<'a>(op: &'a Map<String, Value>, key: &str) -> io::Result<&'a str> {
    op.get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| io::Error::other(format!("{key} is required")))
}

fn nullable_id(op: &Map<String, Value>, key: &str) -> io::Result<Option<String>> {
    match op.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => {
            Ok((!value.trim().is_empty()).then(|| value.trim().to_owned()))
        }
        Some(_) => Err(io::Error::other(format!("{key} must be a string or null"))),
    }
}

fn enum_value<'a>(
    op: &'a Map<String, Value>,
    key: &str,
    allowed: &[&str],
) -> io::Result<Option<&'a str>> {
    let Some(value) = op.get(key) else {
        return Ok(None);
    };
    let value = value
        .as_str()
        .map(str::trim)
        .filter(|value| allowed.contains(value))
        .ok_or_else(|| io::Error::other(format!("invalid {key}")))?;
    Ok(Some(value))
}

#[cfg(test)]
#[path = "task_field_contract_tests.rs"]
mod task_field_contract_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn operation(value: Value) -> Map<String, Value> {
        value.as_object().cloned().expect("operation")
    }

    #[test]
    fn a_reused_request_id_with_another_title_is_refused() {
        let mut doc = ContextDoc::default();
        let first =
            operation(json!({"op":"task.create","title":"Ship notes","client_request_id":"r1"}));
        assert!(
            !create(&mut doc, &first, "claude-1")
                .expect("create")
                .replayed
        );
        // A retry, title spacing aside, answers with the same task.
        let retry =
            operation(json!({"op":"task.create","title":" Ship notes ","client_request_id":"r1"}));
        let replayed = create(&mut doc, &retry, "claude-1").expect("retry");
        assert!(replayed.replayed);
        assert_eq!(replayed.task_id, "T001");
        let reused =
            operation(json!({"op":"task.create","title":"Other work","client_request_id":"r1"}));
        let Err(error) = create(&mut doc, &reused, "claude-1") else {
            panic!("another title must be refused");
        };
        assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
        assert!(error.to_string().contains("T001"), "{error}");
        // Another caller's id is its own.
        assert!(
            !create(&mut doc, &reused, "codex-1")
                .expect("other caller")
                .replayed
        );
        assert_eq!(doc.tasks.len(), 2);
    }

    #[test]
    fn a_retry_is_compared_with_the_title_the_task_was_created_with() {
        let mut doc = ContextDoc::default();
        let first = operation(json!({"op":"task.create","title":"Ship notes",
            "client_request_id":"r1","client_request_title_sha256":"forged"}));
        create(&mut doc, &first, "claude-1").expect("create");
        assert_eq!(
            doc.tasks[0][REQUEST_TITLE_SHA256],
            json!(title_sha256("Ship notes"))
        );
        update(
            &mut doc,
            &operation(json!({"op":"task.update","task_id":"T001","title":"Ship the notes"})),
        )
        .expect("rename");
        // The retry repeats the request, not the task's title since.
        assert!(
            create(&mut doc, &first, "claude-1")
                .expect("retry after a rename")
                .replayed
        );
        let renamed = operation(
            json!({"op":"task.create","title":"Ship the notes","client_request_id":"r1"}),
        );
        assert!(create(&mut doc, &renamed, "claude-1").is_err());
        // A task created before first titles were kept goes by its current title.
        doc.tasks[0].remove(REQUEST_TITLE_SHA256);
        assert!(
            create(&mut doc, &renamed, "claude-1")
                .expect("current title")
                .replayed
        );
        assert!(create(&mut doc, &first, "claude-1").is_err());
        // A retry may leave the title out, but a title it gives must be one.
        let untitled = operation(json!({"op":"task.create","client_request_id":"r1"}));
        assert!(
            create(&mut doc, &untitled, "claude-1")
                .expect("no title")
                .replayed
        );
        let null_title =
            operation(json!({"op":"task.create","title":null,"client_request_id":"r1"}));
        let Err(error) = create(&mut doc, &null_title, "claude-1") else {
            panic!("a null title must be refused");
        };
        assert_eq!(error.to_string(), "title is required");
        // Only a create with a client_request_id keeps a digest.
        let plain = operation(
            json!({"op":"task.create","title":"Plain","client_request_title_sha256":"forged"}),
        );
        create(&mut doc, &plain, "claude-1").expect("plain create");
        assert!(!doc.tasks[1].contains_key(REQUEST_TITLE_SHA256));
        assert_eq!(doc.tasks.len(), 2);
    }

    #[test]
    fn structural_validation_rejects_invalid_task_mutations() {
        let mut doc = ContextDoc::default();
        create(
            &mut doc,
            &operation(json!({"op":"task.create","title":"root"})),
            "user",
        )
        .expect("root");
        create(
            &mut doc,
            &operation(json!({"op":"task.create","title":"child","parent_id":"T001"})),
            "user",
        )
        .expect("child");
        assert_eq!(doc.tasks[0]["task_type"], "standard");
        assert_eq!(doc.tasks[1]["task_type"], "free");

        for invalid in [
            json!({"op":"task.create","title":"bad","status":"bogus"}),
            json!({"op":"task.create","title":"bad","task_type":"bogus"}),
            json!({"op":"task.create","title":"bad","waiting_on":"bogus"}),
        ] {
            assert!(create(&mut doc, &operation(invalid), "user").is_err());
        }
        for invalid in [
            json!({"op":"task.update","task_id":"T001","title":"  "}),
            json!({"op":"task.update","task_id":"T001","parent_id":"T999"}),
            json!({"op":"task.update","task_id":"T001","parent_id":"T002"}),
            json!({"op":"task.update","task_id":"T001","task_type":"bogus"}),
        ] {
            assert!(update(&mut doc, &operation(invalid)).is_err());
        }
        assert!(
            move_task(
                &mut doc,
                &operation(json!({"op":"task.move","task_id":"T001","status":"bogus"}))
            )
            .is_err()
        );
        assert!(
            move_task(
                &mut doc,
                &operation(json!({
                    "op":"task.move","task_id":"T001","status":"active","notes":"ignored"
                }))
            )
            .is_err()
        );
        assert_eq!(doc.tasks[0]["title"], "root");
        assert_eq!(doc.tasks[0]["status"], "planned");
        assert!(doc.tasks[0].get("parent_id").is_none());
    }

    #[test]
    fn archive_restore_and_delete_preserve_task_history() {
        let mut doc = ContextDoc::default();
        create(
            &mut doc,
            &operation(json!({"op":"task.create","title":"task"})),
            "user",
        )
        .expect("create");
        assert!(
            restore(
                &mut doc,
                &operation(json!({"op":"task.restore","task_id":"T001"}))
            )
            .is_err()
        );
        move_task(
            &mut doc,
            &operation(json!({"op":"task.move","task_id":"T001","status":"active"})),
        )
        .expect("active");
        assert!(
            delete(
                &mut doc,
                &operation(json!({"op":"task.delete","task_id":"T001"}))
            )
            .is_err()
        );
        move_task(
            &mut doc,
            &operation(json!({"op":"task.move","task_id":"T001","status":"archived"})),
        )
        .expect("archive");
        assert_eq!(doc.tasks[0]["archived_from"], "active");
        restore(
            &mut doc,
            &operation(json!({"op":"task.restore","task_id":"T001"})),
        )
        .expect("restore");
        assert_eq!(doc.tasks[0]["status"], "active");
        assert!(doc.tasks[0].get("archived_from").is_none());

        let mut disposable = ContextDoc::default();
        create(
            &mut disposable,
            &operation(json!({"op":"task.create","title":"root"})),
            "user",
        )
        .expect("root");
        create(
            &mut disposable,
            &operation(json!({"op":"task.create","title":"child","parent_id":"T001"})),
            "user",
        )
        .expect("child");
        delete(
            &mut disposable,
            &operation(json!({"op":"task.delete","task_id":"T001"})),
        )
        .expect("delete planned subtree");
        assert!(disposable.tasks.is_empty());
    }

    #[test]
    fn execution_history_cannot_be_cleared_by_returning_to_planned_or_client_fields() {
        for initial in ["planned", "active", "done"] {
            let mut doc = ContextDoc::default();
            create(
                &mut doc,
                &operation(json!({"title":"work", "status":initial, "ever_executed":false})),
                "user",
            )
            .expect("valid test fixture");
            if initial == "planned" {
                assert!(doc.tasks[0].get("ever_executed").is_none());
                move_task(
                    &mut doc,
                    &operation(json!({"task_id":"T001", "status":"active"})),
                )
                .expect("valid test fixture");
            }
            move_task(
                &mut doc,
                &operation(json!({"task_id":"T001", "status":"planned"})),
            )
            .expect("valid test fixture");
            update(
                &mut doc,
                &operation(json!({"task_id":"T001", "ever_executed":false})),
            )
            .expect("valid test fixture");
            assert_eq!(doc.tasks[0]["ever_executed"], true);
            assert!(delete(&mut doc, &operation(json!({"task_id":"T001"}))).is_err());
        }
        let mut legacy = ContextDoc::default();
        create(
            &mut legacy,
            &operation(json!({"title":"old archived"})),
            "user",
        )
        .expect("valid test fixture");
        legacy.tasks[0].insert("status".into(), json!("archived"));
        legacy.tasks[0].insert("archived_from".into(), json!("done"));
        restore(&mut legacy, &operation(json!({"task_id":"T001"}))).expect("valid test fixture");
        move_task(
            &mut legacy,
            &operation(json!({"task_id":"T001", "status":"planned"})),
        )
        .expect("valid test fixture");
        assert!(delete(&mut legacy, &operation(json!({"task_id":"T001"}))).is_err());
    }

    #[test]
    fn source_is_structured_optional_and_does_not_change_task_identity() {
        let source =
            json!({"scope_key":"s_project", "path":"docs/BACKLOG.md", "entry_id":"abcdef123456"});
        let mut doc = ContextDoc::default();
        create(
            &mut doc,
            &operation(json!({"title":"work", "source":source})),
            "user",
        )
        .expect("valid test fixture");
        update(
            &mut doc,
            &operation(json!({"task_id":"T001", "title":"renamed"})),
        )
        .expect("valid test fixture");
        assert_eq!(doc.tasks[0]["source"], source);
        for bad in [
            json!({}),
            json!({"scope_key":"s", "path":"../secret", "entry_id":"abcdef123456"}),
            json!({"scope_key":"s", "path":"BACKLOG.md", "entry_id":"not-an-id"}),
        ] {
            assert!(
                update(
                    &mut doc,
                    &operation(json!({"task_id":"T001", "source":bad}))
                )
                .is_err()
            );
        }
        update(
            &mut doc,
            &operation(json!({"task_id":"T001", "source":null})),
        )
        .expect("valid test fixture");
        assert!(doc.tasks[0]["source"].is_null());
        assert_eq!(doc.tasks[0]["id"], "T001");
    }

    fn at(seconds: i64) -> DateTime<Utc> {
        DateTime::from_timestamp(1_800_000_000 + seconds, 0).expect("timestamp")
    }

    fn claimed_doc() -> ContextDoc {
        let mut doc = ContextDoc::default();
        create(
            &mut doc,
            &operation(json!({"title":"work",
                "claimed_by":"forged","claim_expires_at":"2999-01-01T00:00:00Z"})),
            "user",
        )
        .expect("create");
        // A create cannot forge a claim.
        assert!(doc.tasks[0].get("claimed_by").is_none());
        doc
    }

    #[test]
    fn a_claim_blocks_another_actor_and_never_expires_on_its_own() {
        let mut doc = claimed_doc();
        claim_at(
            &mut doc,
            &operation(json!({"task_id":"T001"})),
            "codex-1",
            at(0),
        )
        .expect("first claim");
        assert_eq!(doc.tasks[0]["claimed_by"], "codex-1");
        assert_eq!(doc.tasks[0]["assignee"], "codex-1");
        assert_eq!(doc.tasks[0]["claimed_at"], format_ts(at(0)));
        assert!(doc.tasks[0].get("claim_expires_at").is_none());

        // No built-in expiry: however much time passes, another actor's
        // claim still fails, naming the holder.
        for when in [at(599), at(86_400 * 365)] {
            let Err(error) = claim_at(
                &mut doc,
                &operation(json!({"task_id":"T001"})),
                "claude-1",
                when,
            ) else {
                panic!("a held claim must block another actor");
            };
            assert!(error.to_string().contains("codex-1"), "{error}");
            assert_eq!(doc.tasks[0]["claimed_by"], "codex-1");
        }
    }

    #[test]
    fn the_holder_reclaims_and_releases_their_own_claim() {
        let mut doc = claimed_doc();
        let claim_op = operation(json!({"task_id":"T001"}));
        claim_at(&mut doc, &claim_op, "codex-1", at(0)).expect("claim");
        // Re-claiming is a harmless no-op that refreshes claimed_at.
        claim_at(&mut doc, &claim_op, "codex-1", at(500)).expect("re-claim");
        assert_eq!(doc.tasks[0]["claimed_by"], "codex-1");
        assert_eq!(doc.tasks[0]["claimed_at"], format_ts(at(500)));

        // Another actor cannot release it; the holder can, and releasing
        // again is a no-op.
        assert!(release(&mut doc, &operation(json!({"task_id":"T001"})), "claude-1").is_err());
        release(&mut doc, &operation(json!({"task_id":"T001"})), "codex-1").expect("release");
        assert!(doc.tasks[0].get("claimed_by").is_none());
        release(&mut doc, &operation(json!({"task_id":"T001"})), "claude-1")
            .expect("release of an unclaimed task");
        claim_at(&mut doc, &claim_op, "claude-1", at(501)).expect("claim after release");
        // Force clears another actor's claim (daemon restricts it to
        // foreman/user).
        release(
            &mut doc,
            &operation(json!({"task_id":"T001","force":true})),
            "user",
        )
        .expect("force release");
        assert!(doc.tasks[0].get("claimed_by").is_none());
    }

    #[test]
    fn reassigning_away_from_the_holder_clears_their_claim() {
        let mut doc = claimed_doc();
        claim_at(
            &mut doc,
            &operation(json!({"task_id":"T001"})),
            "codex-1",
            at(0),
        )
        .expect("claim");

        // An update that does not touch assignee, and round-tripping the
        // holder as assignee, both keep the claim.
        update(
            &mut doc,
            &operation(json!({"task_id":"T001","title":"renamed"})),
        )
        .expect("unrelated update");
        assert_eq!(doc.tasks[0]["claimed_by"], "codex-1");
        update(
            &mut doc,
            &operation(json!({"task_id":"T001","assignee":"codex-1"})),
        )
        .expect("round-trip assignee");
        assert_eq!(doc.tasks[0]["claimed_by"], "codex-1");

        // Reassigning to someone else ends the holder's claim, so the new
        // assignee can claim the task.
        update(
            &mut doc,
            &operation(json!({"task_id":"T001","assignee":"claude-1"})),
        )
        .expect("reassign");
        assert!(doc.tasks[0].get("claimed_by").is_none());
        claim_at(
            &mut doc,
            &operation(json!({"task_id":"T001"})),
            "claude-1",
            at(1),
        )
        .expect("new assignee claims");

        // Unassigning likewise clears a claim held by anyone.
        update(
            &mut doc,
            &operation(json!({"task_id":"T001","assignee":null})),
        )
        .expect("unassign");
        assert!(doc.tasks[0].get("claimed_by").is_none());
    }

    #[test]
    fn finishing_a_task_releases_its_claim() {
        let mut doc = claimed_doc();
        claim_at(
            &mut doc,
            &operation(json!({"task_id":"T001"})),
            "codex-1",
            at(0),
        )
        .expect("claim");
        move_task(
            &mut doc,
            &operation(json!({"task_id":"T001","status":"active"})),
        )
        .expect("active keeps the claim");
        assert_eq!(doc.tasks[0]["claimed_by"], "codex-1");
        move_task(
            &mut doc,
            &operation(json!({"task_id":"T001","status":"done"})),
        )
        .expect("done");
        assert!(doc.tasks[0].get("claimed_by").is_none());
        assert!(
            claim_at(
                &mut doc,
                &operation(json!({"task_id":"T001"})),
                "codex-1",
                at(1)
            )
            .is_err(),
            "a done task cannot be claimed"
        );
    }

    #[test]
    fn claim_input_is_validated() {
        let mut doc = claimed_doc();
        for invalid in [
            json!({"task_id":"T001","lease_seconds":600}),
            json!({"task_id":"T001","notes":"ignored"}),
            json!({}),
        ] {
            assert!(claim_at(&mut doc, &operation(invalid), "codex-1", at(0)).is_err());
        }
        assert!(
            release(
                &mut doc,
                &operation(json!({"task_id":"T001","force":"yes"})),
                "codex-1"
            )
            .is_err()
        );
        assert!(doc.tasks[0].get("claimed_by").is_none());
    }
}
