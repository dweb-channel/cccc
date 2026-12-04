use cccc_contracts::Event;
use serde_json::Value;
use std::collections::HashMap;
use std::hash::Hash;

pub(super) const MAX_ACTIVE_STREAMS: usize = 1_024;

/// Bound abandoned stream handles. Evicted streams safely fall back to their
/// final `chat.message`, so cleanup must prefer eviction over unbounded growth.
pub(super) fn trim_active<K, V>(streams: &mut HashMap<K, V>)
where
    K: Clone + Eq + Hash,
{
    while streams.len() > MAX_ACTIVE_STREAMS {
        let Some(key) = streams.keys().next().cloned() else {
            break;
        };
        streams.remove(&key);
    }
}

/// Read a string field of a stream event, trimmed. A missing, non-string or
/// whitespace-only field reads as empty; each caller decides what empty means.
pub(super) fn event_string(event: &Event, key: &str) -> String {
    event
        .data
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_owned()
}
