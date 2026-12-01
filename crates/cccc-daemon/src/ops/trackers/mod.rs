//! Capture the configured Group source, release the dispatch permit during provider I/O,
//! then recheck the connection and caller under the permit before returning data or applying it.
mod tasks;
use super::operation::{Operation, Policy, validate_bindings};
use crate::dispatch::{OpError, OpResult, object, required_arg, string_arg};
use crate::dispatch_concurrency::DispatchLocks;
use cccc_contracts::DaemonRequest;
use cccc_core::trackers::{Error, Page, Provider, TrackerIssue, TrackerSettings};
use cccc_core::{GroupDoc, HomeLayout, permissions};
use serde_json::{Value, json};

pub(super) fn resolve_operation(request: &DaemonRequest) -> Option<Operation> {
    Some(match request.op.as_str() {
        "tracker_settings_get" => Operation::new(Policy::Read, settings),
        "tracker_settings_set" => Operation::new(Policy::Write, settings),
        "tracker_list" => Operation::new(Policy::Read, run_sync),
        "tracker_import" | "tracker_refresh" => Operation::new(Policy::Write, run_sync),
        _ => return None,
    })
}

pub(crate) fn reads_provider(request: &DaemonRequest) -> bool {
    matches!(
        request.op.as_str(),
        "tracker_list" | "tracker_import" | "tracker_refresh"
    )
}

fn failure(err: Error) -> OpError {
    let code = match err {
        Error::Invalid(_) => "invalid_args",
        Error::Unconfigured => "tracker_not_configured",
        Error::SourceChanged => "tracker_source_changed",
        Error::Provider(_) => "tracker_read_failed",
        Error::Storage => "io_error",
    };
    OpError::new(code, err.to_string())
}

fn by(request: &DaemonRequest) -> String {
    string_arg(request, "by").unwrap_or_else(|| "user".into())
}

fn group(home: &HomeLayout, request: &DaemonRequest) -> Result<GroupDoc, OpError> {
    let group = super::context::load_group(home, &required_arg(request, "group_id")?)?;
    permissions::require_group_member(&group, &by(request))
        .map_err(|e| OpError::new("permission_denied", e.to_string()))?;
    Ok(group)
}

fn settings(home: &HomeLayout, request: &DaemonRequest) -> OpResult {
    if by(request) != "user" {
        return Err(OpError::new(
            "permission_denied",
            "Only the user can configure tracker connections",
        ));
    }
    let path = TrackerSettings::path(home, &group(home, request)?);
    let mut config = TrackerSettings::read(&path).map_err(failure)?;
    if request.op == "tracker_settings_set" {
        config
            .update(
                &path,
                request.args.get("github_repo"),
                request.args.get("jira"),
            )
            .map_err(failure)?;
    }
    object(config.public())
}

enum Read {
    List {
        query: String,
        cursor: Option<String>,
    },
    Import {
        key: String,
    },
    Refresh {
        key: String,
        id: String,
        rev: u64,
        original_title: String,
    },
}

struct Plan {
    config: TrackerSettings,
    generation: String,
    provider: Provider,
    instance: String,
    read: Read,
}

enum Prepared {
    Existing(serde_json::Map<String, Value>),
    Fetch(Box<Plan>),
}

enum Fetched {
    Page(Page),
    Issue(TrackerIssue),
}

fn prepare(home: &HomeLayout, request: &DaemonRequest) -> Result<Prepared, OpError> {
    let group = group(home, request)?;
    let config = TrackerSettings::read(&TrackerSettings::path(home, &group)).map_err(failure)?;
    let (provider, instance, read) = if request.op == "tracker_refresh" {
        let (source, id, rev) = tasks::refresh_target(home, request)?;
        config
            .check_key(source.provider, &source.instance, &source.key)
            .map_err(failure)?;
        (
            source.provider,
            source.instance,
            Read::Refresh {
                key: source.key,
                id,
                rev,
                original_title: source.title_at_import,
            },
        )
    } else {
        let provider =
            serde_json::from_value(request.args.get("provider").cloned().unwrap_or_default())
                .map_err(|_| OpError::invalid("Choose github or jira"))?;
        let instance = config.instance(provider).map_err(failure)?.to_owned();
        let read = if request.op == "tracker_list" {
            Read::List {
                query: string_arg(request, "query").unwrap_or_default(),
                cursor: string_arg(request, "cursor"),
            }
        } else {
            if required_arg(request, "instance")? != instance {
                return Err(failure(Error::SourceChanged));
            }
            let key = required_arg(request, "key")?;
            config
                .check_key(provider, &instance, &key)
                .map_err(failure)?;
            let doc = tasks::load(home, &group.group_id)?;
            if let Some(result) = tasks::existing(&doc, provider, &instance, &key, &by(request))? {
                return Ok(Prepared::Existing(result));
            }
            Read::Import { key }
        };
        (provider, instance, read)
    };
    Ok(Prepared::Fetch(Box::new(Plan {
        config,
        generation: group.generation,
        provider,
        instance,
        read,
    })))
}

impl Plan {
    fn fetch(&self) -> Result<Fetched, OpError> {
        match &self.read {
            Read::List { query, cursor } => self
                .config
                .list(self.provider, query, cursor.as_deref())
                .map(Fetched::Page),
            Read::Import { key } | Read::Refresh { key, .. } => self
                .config
                .issue(self.provider, &self.instance, key)
                .map(Fetched::Issue),
        }
        .map_err(failure)
    }
    fn finish(&self, home: &HomeLayout, request: &DaemonRequest, fetched: Fetched) -> OpResult {
        let group = group(home, request)?;
        if group.generation != self.generation
            || TrackerSettings::read(&TrackerSettings::path(home, &group)).map_err(failure)?
                != self.config
        {
            return Err(failure(Error::SourceChanged));
        }
        let doc = tasks::load(home, &group.group_id)?;
        match (&self.read, fetched) {
            (Read::List { .. }, Fetched::Page(page)) => {
                let issues: Vec<_> = page
                    .issues
                    .iter()
                    .map(|issue| {
                        let mut row = issue.summary();
                        row["task_id"] =
                            tasks::linked(&doc, self.provider, &self.instance, &issue.key)
                                .and_then(|t| t.get("id"))
                                .cloned()
                                .unwrap_or(Value::Null);
                        row
                    })
                    .collect();
                object(
                    json!({"instance":self.instance,"issues":issues,"next_cursor":page.next_cursor}),
                )
            }
            (Read::Import { key }, Fetched::Issue(issue)) => {
                if let Some(result) =
                    tasks::existing(&doc, self.provider, &self.instance, key, &by(request))?
                {
                    return Ok(result);
                }
                tasks::import(home, request, &doc, self.provider, &self.instance, &issue)
            }
            (
                Read::Refresh {
                    id,
                    rev,
                    original_title,
                    ..
                },
                Fetched::Issue(issue),
            ) => tasks::refresh(
                home,
                request,
                &doc,
                id,
                *rev,
                tasks::fields(&doc, self.provider, &self.instance, &issue, original_title),
                issue.status,
            ),
            _ => Err(OpError::invalid("Unexpected tracker response")),
        }
    }
}

fn run_sync(home: &HomeLayout, request: &DaemonRequest) -> OpResult {
    match prepare(home, request)? {
        Prepared::Existing(result) => Ok(result),
        Prepared::Fetch(plan) => plan.finish(home, request, plan.fetch()?),
    }
}

async fn worker<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, OpError> + Send + 'static,
) -> Result<T, OpError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| OpError::new("dispatch_failed", "Tracker worker did not complete"))?
}

async fn phase<T: Send + 'static>(
    home: &HomeLayout,
    request: &DaemonRequest,
    locks: &DispatchLocks,
    work: impl FnOnce(&HomeLayout, &DaemonRequest) -> Result<T, OpError> + Send + 'static,
) -> Result<T, OpError> {
    let permit = locks.acquire_for(home, request).await;
    let home = home.clone();
    let owned_request = request.clone();
    worker(move || {
        let _permit = permit;
        validate_bindings(&home, &owned_request)?;
        work(&home, &owned_request)
    })
    .await
}

pub(crate) async fn run(
    home: &HomeLayout,
    request: &DaemonRequest,
    locks: &DispatchLocks,
) -> OpResult {
    match phase(home, request, locks, prepare).await? {
        Prepared::Existing(result) => Ok(result),
        Prepared::Fetch(plan) => {
            let (plan, result) = worker(move || {
                let result = plan.fetch()?;
                Ok((plan, result))
            })
            .await?;
            phase(home, request, locks, move |home, request| {
                plan.finish(home, request, result)
            })
            .await
        }
    }
}
