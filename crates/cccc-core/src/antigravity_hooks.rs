//! Opt-in global lifecycle handlers. Never called for the default-off policy.
use serde_json::Value;
use std::{
    io,
    path::{Path, PathBuf},
};

fn resolved(path: &Path) -> io::Result<PathBuf> {
    match std::fs::canonicalize(path) {
        Ok(path) => Ok(path),
        Err(error) if path.is_symlink() => Err(error),
        Err(_) => Ok(path.to_owned()),
    }
}

pub fn ensure(path: &Path) -> io::Result<()> {
    let resolved = resolved(path)?;
    let handler = crate::antigravity_hook::hook_handler();
    if hook_entry_ready(
        read_hooks(&resolved)?.get(crate::antigravity_hook::HOOK_ENTRY_NAME),
        &handler,
        &resolved,
    )? {
        return Ok(());
    }
    // Preserve all user-defined hooks (including extra events or handlers under
    // the same group name) and serialize concurrent CCCC launches before writing.
    crate::fs::with_exclusive_lock(&resolved.with_extension("cccc.lock"), || {
        let mut hooks = read_hooks(&resolved)?;
        if hook_entry_ready(
            hooks.get(crate::antigravity_hook::HOOK_ENTRY_NAME),
            &handler,
            &resolved,
        )? {
            return Ok(());
        }
        let merged = merge_hook_entry(
            hooks.get(crate::antigravity_hook::HOOK_ENTRY_NAME),
            &handler,
            &resolved,
        )?;
        hooks.insert(crate::antigravity_hook::HOOK_ENTRY_NAME.into(), merged);
        crate::fs::write_json(&resolved, &hooks)
    })
}

const TRACKED_HOOK_EVENTS: [&str; 3] = ["SessionStart", "PreInvocation", "Stop"];

fn hook_entry_ready(existing: Option<&Value>, handler: &Value, path: &Path) -> io::Result<bool> {
    let Some(entry) = existing else {
        return Ok(false);
    };
    let object = validate_hook_group(entry, path)?;
    Ok(TRACKED_HOOK_EVENTS.iter().all(|event| {
        object
            .get(*event)
            .and_then(Value::as_array)
            .is_some_and(|handlers| handlers.iter().any(|item| item == handler))
    }))
}

fn merge_hook_entry(existing: Option<&Value>, handler: &Value, path: &Path) -> io::Result<Value> {
    let mut object = match existing {
        None => serde_json::Map::new(),
        Some(entry) => validate_hook_group(entry, path)?.clone(),
    };
    for event in TRACKED_HOOK_EVENTS {
        match object.get_mut(event) {
            None => {
                object.insert(event.into(), Value::Array(vec![handler.clone()]));
            }
            Some(Value::Array(handlers)) => {
                if !handlers.iter().any(|item| item == handler) {
                    handlers.push(handler.clone());
                }
            }
            Some(_) => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!(
                        "invalid Antigravity hook event `{event}` under `{}` in {}; expected an array",
                        crate::antigravity_hook::HOOK_ENTRY_NAME,
                        path.display()
                    ),
                ));
            }
        }
    }
    Ok(Value::Object(object))
}

fn validate_hook_group<'a>(
    entry: &'a Value,
    path: &Path,
) -> io::Result<&'a serde_json::Map<String, Value>> {
    let object = entry.as_object().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!(
                "invalid Antigravity hook group `{}` in {}; expected a JSON object",
                crate::antigravity_hook::HOOK_ENTRY_NAME,
                path.display()
            ),
        )
    })?;
    if object.get("enabled") == Some(&Value::Bool(false)) {
        return Err(io::Error::other(format!(
            "Antigravity hook group `{}` in {} is disabled (`enabled: false`); re-enable or remove it before starting the Actor",
            crate::antigravity_hook::HOOK_ENTRY_NAME,
            path.display()
        )));
    }
    for event in TRACKED_HOOK_EVENTS {
        if let Some(value) = object.get(event)
            && !value.is_array()
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!(
                    "invalid Antigravity hook event `{event}` under `{}` in {}; expected an array",
                    crate::antigravity_hook::HOOK_ENTRY_NAME,
                    path.display()
                ),
            ));
        }
    }
    Ok(object)
}

fn read_hooks(path: &Path) -> io::Result<serde_json::Map<String, Value>> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Default::default()),
        Err(error) => return Err(error),
    };
    serde_json::from_slice::<Value>(&bytes)
        .ok()
        .and_then(|value| value.as_object().cloned())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, format!(
            "invalid Antigravity hooks configuration at {}; correct the JSON before starting the Actor",
            path.display()
        )))
}

/// Remove only our command handlers; preserve all unrelated groups, events and
/// user handlers, including those sharing our group. Missing files stay missing.
pub fn remove(path: &Path) -> io::Result<()> {
    let resolved = resolved(path)?;
    let existing = read_hooks(&resolved)?;
    if !existing.contains_key(crate::antigravity_hook::HOOK_ENTRY_NAME) {
        return Ok(());
    }
    crate::fs::with_exclusive_lock(&resolved.with_extension("cccc.lock"), || {
        let mut hooks = read_hooks(&resolved)?;
        let Some(entry) = hooks.get_mut(crate::antigravity_hook::HOOK_ENTRY_NAME) else {
            return Ok(());
        };
        let object = entry.as_object_mut().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                "invalid Antigravity cccc-runtime-state hook group",
            )
        })?;
        let before = object.clone();
        for event in TRACKED_HOOK_EVENTS {
            if let Some(handlers) = object.get_mut(event) {
                let handlers = handlers.as_array_mut().ok_or_else(|| {
                    io::Error::new(
                        io::ErrorKind::InvalidData,
                        "invalid Antigravity lifecycle hook handlers",
                    )
                })?;
                handlers.retain(|handler| !is_ours(handler));
                if handlers.is_empty() {
                    object.remove(event);
                }
            }
        }
        if *object == before {
            return Ok(());
        }
        if object.keys().all(|key| key == "enabled") {
            hooks.remove(crate::antigravity_hook::HOOK_ENTRY_NAME);
        }
        crate::fs::write_json(&resolved, &hooks)
    })
}

fn is_ours(handler: &Value) -> bool {
    handler.get("type").and_then(Value::as_str) == Some("command")
        && handler.get("command").and_then(Value::as_str)
            == Some(crate::antigravity_hook::hook_command())
}

#[cfg(test)]
mod tests;
