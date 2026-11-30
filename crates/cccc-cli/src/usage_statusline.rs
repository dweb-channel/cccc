//! `cccc runtime usage-statusline`: the status line command of a CCCC-managed
//! Claude member. Claude passes its session JSON on stdin; the subscription
//! limits in it are recorded for the member, and a status line is printed.
//! It never fails the status bar: bad input is ignored and an empty line
//! printed.

use crate::args::UsageStatuslineArgs;
use cccc_core::HomeLayout;
use cccc_core::usage_limits::{self, claude_statusline};
use std::io::{Read, Write};
use std::process::Stdio;

const MAX_STDIN_BYTES: u64 = 1024 * 1024;

pub(crate) fn run(args: &UsageStatuslineArgs) -> anyhow::Result<()> {
    let mut raw = Vec::new();
    let read = std::io::stdin()
        .take(MAX_STDIN_BYTES + 1)
        .read_to_end(&mut raw)
        .is_ok();
    let raw = if read && raw.len() as u64 <= MAX_STDIN_BYTES {
        raw
    } else {
        Vec::new()
    };
    let owner = Owner::from_args(args);
    let line = handle(owner.as_ref(), &raw);
    let line = args
        .forward
        .as_deref()
        .and_then(|command| forward(command, &raw))
        .unwrap_or(line);
    let mut stdout = std::io::stdout().lock();
    let _ = writeln!(stdout, "{line}");
    Ok(())
}

pub(crate) struct Owner {
    home: HomeLayout,
    group_id: String,
    actor_id: String,
}

impl Owner {
    fn from_args(args: &UsageStatuslineArgs) -> Option<Self> {
        let value = |given: &Option<String>, name: &str| {
            given
                .clone()
                .or_else(|| cccc_core::home::context_var(name))
                .map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty())
        };
        let home = match value(&args.home, "CCCC_HOME") {
            Some(path) => HomeLayout::from_path(path).ok()?,
            None => HomeLayout::resolve().ok()?,
        };
        Some(Self {
            home,
            group_id: value(&args.group, "CCCC_GROUP_ID")?,
            actor_id: value(&args.actor, "CCCC_ACTOR_ID")?,
        })
    }
}

/// Record the limits in one status line input and return CCCC's own line.
pub(crate) fn handle(owner: Option<&Owner>, raw: &[u8]) -> String {
    let Ok(payload) = serde_json::from_slice::<serde_json::Value>(raw) else {
        return String::new();
    };
    let Some(report) = claude_statusline::parse(&payload) else {
        return String::new();
    };
    let line = usage_limits::status_line(&report.windows);
    if let Some(owner) = owner {
        // A record that cannot be written leaves the status bar unchanged.
        let _ = usage_limits::record_now(&owner.home, &owner.group_id, &owner.actor_id, report);
    }
    line
}

/// Run the user's own status line command on the same input and return its
/// output, or `None` when it fails.
fn forward(command: &str, raw: &[u8]) -> Option<String> {
    // Claude runs status line commands through a POSIX shell, on Windows too.
    let mut process = cccc_runtime::background_command("sh");
    process.args(["-c", command]);
    let mut child = process
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(raw);
    }
    let output = child.wait_with_output().ok()?;
    output.status.success().then(|| {
        String::from_utf8_lossy(&output.stdout)
            .trim_end()
            .to_owned()
    })
}

#[cfg(test)]
impl Owner {
    pub(crate) fn new(home: HomeLayout, group_id: &str, actor_id: &str) -> Self {
        Self {
            home,
            group_id: group_id.to_owned(),
            actor_id: actor_id.to_owned(),
        }
    }
}

#[cfg(test)]
#[path = "usage_statusline_tests.rs"]
mod tests;
