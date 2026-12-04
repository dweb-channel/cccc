use std::collections::VecDeque;
use std::io;

const MAX_PENDING_NATIVE_INPUTS: usize = 64;

#[derive(Debug)]
pub(super) struct PendingNativeInput {
    pub(super) delegation_id: String,
    pub(super) expected_text: String,
    observed_text: String,
}

pub(super) fn register(
    pending: &mut VecDeque<PendingNativeInput>,
    delegation_id: String,
    text: String,
) -> io::Result<()> {
    if let Some(existing) = pending
        .iter()
        .find(|item| item.delegation_id == delegation_id)
    {
        return if existing.expected_text == text {
            Ok(())
        } else {
            Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Voice delegation id was reused with different input",
            ))
        };
    }
    if pending.len() >= MAX_PENDING_NATIVE_INPUTS {
        return Err(io::Error::new(
            io::ErrorKind::WouldBlock,
            "managed Runtime native input correlation capacity is full",
        ));
    }
    pending.push_back(PendingNativeInput {
        delegation_id,
        expected_text: text,
        observed_text: String::new(),
    });
    Ok(())
}

pub(super) fn forget(pending: &mut VecDeque<PendingNativeInput>, delegation_id: &str) {
    if let Some(index) = pending
        .iter()
        .position(|item| item.delegation_id == delegation_id)
    {
        pending.remove(index);
    }
}

/// Match an authoritative Runtime echo to its exact registered input.
///
/// Missing or reordered echoes cannot block independently confirmed later inputs. Identical
/// payloads retain registration order. Partial candidates are cleared after a complete echo so
/// a later unrelated suffix cannot consume an older input.
pub(super) fn observe(pending: &mut VecDeque<PendingNativeInput>, text: &str) -> Option<String> {
    // A full echo is stronger evidence than another input's accumulated prefix.
    let index = pending
        .iter()
        .position(|item| item.expected_text == text)
        .or_else(|| {
            pending.iter_mut().enumerate().find_map(|(index, item)| {
                let combined = format!("{}{text}", item.observed_text);
                if item.expected_text.starts_with(&combined) {
                    item.observed_text = combined;
                } else if item.expected_text.starts_with(text) {
                    item.observed_text = text.to_owned();
                } else {
                    item.observed_text.clear();
                    return None;
                }
                (item.observed_text == item.expected_text).then_some(index)
            })
        })?;
    let matched = pending.remove(index)?;
    for item in pending {
        item.observed_text.clear();
    }
    Some(matched.delegation_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicate_registration_is_idempotent_but_cannot_change_text() {
        let mut pending = VecDeque::new();
        register(&mut pending, "d1".into(), "same".into()).expect("register");
        register(&mut pending, "d1".into(), "same".into()).expect("idempotent replay");
        assert_eq!(pending.len(), 1);
        assert_eq!(
            register(&mut pending, "d1".into(), "different".into())
                .expect_err("changed replay")
                .kind(),
            io::ErrorKind::InvalidInput
        );
    }
}
