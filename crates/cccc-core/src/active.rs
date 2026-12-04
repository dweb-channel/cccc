use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io;

use crate::HomeLayout;
use crate::fs::{read_json, write_json_committed};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct ActiveState {
    v: u8,
    active_group_id: String,
    updated_at: String,
}

impl ActiveState {
    fn new(group_id: &str) -> Self {
        Self {
            v: 1,
            active_group_id: group_id.trim().to_owned(),
            updated_at: cccc_contracts::utc_now(),
        }
    }
}

pub fn get(home: &HomeLayout) -> io::Result<Option<String>> {
    let path = home.root().join("active.json");
    if !path.exists() {
        return Ok(None);
    }
    let raw: Value = read_json(&path)?;
    let object = raw.as_object();
    let has_canonical_key = object.is_some_and(|value| value.contains_key("active_group_id"));
    let group_id = object
        .and_then(|value| {
            value
                .get(if has_canonical_key {
                    "active_group_id"
                } else {
                    "group_id"
                })
                .and_then(Value::as_str)
        })
        .unwrap_or_default()
        .trim()
        .to_owned();
    Ok((!group_id.is_empty()).then_some(group_id))
}

pub fn set(home: &HomeLayout, group_id: &str) -> io::Result<()> {
    if group_id.trim().is_empty() {
        return Err(io::Error::other("group_id is required"));
    }
    write_json_committed(
        &home.root().join("active.json"),
        &ActiveState::new(group_id),
    )
}

pub fn clear(home: &HomeLayout) -> io::Result<()> {
    write_json_committed(&home.root().join("active.json"), &ActiveState::new(""))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs::write_json;
    use serde_json::json;

    #[test]
    fn reading_active_group_formats_preserves_the_original_document() {
        let temp = tempfile::tempdir().expect("tempdir");
        let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
        home.initialize().expect("initialize");
        let path = home.root().join("active.json");
        for (case, document, expected) in [
            (
                "Python v1",
                json!({"v":1,"active_group_id":"g_python","updated_at":"2026-08-09T00:00:00Z"}),
                Some("g_python"),
            ),
            (
                "legacy Rust",
                json!({"group_id":"g_legacy"}),
                Some("g_legacy"),
            ),
            (
                "empty canonical selection overrides stale legacy",
                json!({"v":1,"active_group_id":"","group_id":"g_stale","updated_at":"2026-08-09T00:00:00Z"}),
                None,
            ),
        ] {
            write_json(&path, &document).expect("write fixture");
            assert_eq!(get(&home).expect("read").as_deref(), expected, "{case}");
            assert_eq!(
                read_json::<Value>(&path).expect("unchanged file"),
                document,
                "{case}"
            );
        }
    }
}
