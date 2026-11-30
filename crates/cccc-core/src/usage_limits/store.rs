use super::{REFRESH_INTERVAL_SECONDS, UsageRecord, UsageReport, parse_time};
use crate::HomeLayout;
use chrono::{DateTime, SecondsFormat, Utc};
use sha2::{Digest, Sha256};
use std::io;
use std::path::PathBuf;

const SCHEMA_VERSION: u32 = 1;

fn valid_group_id(value: &str) -> bool {
    value.starts_with("g_")
        && value.len() >= 5
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

/// The record file of one Actor. `None` for an id that cannot name a Group.
#[must_use]
pub fn record_path(home: &HomeLayout, group_id: &str, actor_id: &str) -> Option<PathBuf> {
    if !valid_group_id(group_id) || actor_id.trim().is_empty() {
        return None;
    }
    let digest = format!("{:x}", Sha256::digest(actor_id.as_bytes()));
    Some(
        home.groups_dir()
            .join(group_id)
            .join("state")
            .join("usage_limits")
            .join(format!("{}.json", &digest[..32])),
    )
}

/// The Actor's last report, if it has one that belongs to it.
#[must_use]
pub fn read(home: &HomeLayout, group_id: &str, actor_id: &str) -> Option<UsageRecord> {
    let path = record_path(home, group_id, actor_id)?;
    let record = crate::fs::read_json::<UsageRecord>(&path).ok()?;
    (record.v == SCHEMA_VERSION && record.group_id == group_id && record.actor_id == actor_id)
        .then_some(record)
}

/// Store a report for an existing Group's Actor. An unchanged report is
/// written again only after [`REFRESH_INTERVAL_SECONDS`], so a status line
/// that runs on every redraw does not rewrite the file each time. Returns
/// whether the record was written.
pub fn record(
    home: &HomeLayout,
    group_id: &str,
    actor_id: &str,
    report: UsageReport,
    now: DateTime<Utc>,
) -> io::Result<bool> {
    let path = record_path(home, group_id, actor_id)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid usage owner"))?;
    // A report for a deleted Group must not recreate its directory.
    if !home
        .groups_dir()
        .join(group_id)
        .join("group.yaml")
        .is_file()
    {
        return Err(io::Error::new(io::ErrorKind::NotFound, "group not found"));
    }
    if let Some(previous) = read(home, group_id, actor_id)
        && previous.source == report.source
        && previous.windows == report.windows
        && previous.plan == report.plan
        && parse_time(&previous.updated_at)
            .is_some_and(|at| (now - at).num_seconds() < REFRESH_INTERVAL_SECONDS)
    {
        return Ok(false);
    }
    let record = UsageRecord {
        v: SCHEMA_VERSION,
        group_id: group_id.to_owned(),
        actor_id: actor_id.to_owned(),
        source: report.source.to_owned(),
        windows: report.windows,
        plan: report.plan,
        updated_at: now.to_rfc3339_opts(SecondsFormat::Secs, true),
    };
    crate::fs::write_json(&path, &record)?;
    Ok(true)
}

/// [`record`] at the current time.
pub fn record_now(
    home: &HomeLayout,
    group_id: &str,
    actor_id: &str,
    report: UsageReport,
) -> io::Result<bool> {
    record(home, group_id, actor_id, report, Utc::now())
}
