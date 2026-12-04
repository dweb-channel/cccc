//! Git decorations for the workspace file tree.
//!
//! Everything here degrades to "no information" when the workspace is not a git
//! repository or the `git` binary is unavailable, so browsing never depends on git.

use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::time::{Duration, Instant};

const QUERY_BUDGET: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GitStatus {
    Modified,
    Added,
    Deleted,
    Renamed,
    Untracked,
    Conflicted,
}

/// Ignored candidates and subtree status share one bounded Git query budget.
pub(crate) fn decorations(
    root: &Path,
    scope: &str,
    candidates: &[String],
) -> (BTreeSet<String>, BTreeMap<String, GitStatus>) {
    let deadline = Instant::now() + QUERY_BUDGET;
    let ignored = ignored_before(root, candidates, deadline);
    (ignored, status_map_before(root, scope, deadline))
}

fn status_map_before(root: &Path, scope: &str, deadline: Instant) -> BTreeMap<String, GitStatus> {
    let Some(prefix) = repo_prefix(root, deadline) else {
        return BTreeMap::new();
    };
    let pathspec = status_pathspec(scope);
    let Some(stdout) = git_stdout(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=normal",
            "--",
            &pathspec,
        ],
        None,
        deadline,
    ) else {
        return BTreeMap::new();
    };
    parse_status(&stdout, &prefix)
}

/// `"."` keeps the walk inside the workspace root even when the root sits below the repository
/// root; a named directory narrows it further.
fn status_pathspec(scope: &str) -> String {
    let scope = scope.trim_matches('/');
    if scope.is_empty() {
        ".".to_owned()
    } else {
        format!(":(literal){scope}")
    }
}

/// Subset of `candidates` (workspace-relative paths) matched by `.gitignore` rules.
pub fn ignored(root: &Path, candidates: &[String]) -> BTreeSet<String> {
    ignored_before(root, candidates, Instant::now() + QUERY_BUDGET)
}

fn ignored_before(root: &Path, candidates: &[String], deadline: Instant) -> BTreeSet<String> {
    if candidates.is_empty() {
        return BTreeSet::new();
    }
    let mut input = candidates.join("\0");
    input.push('\0');
    let Some(stdout) = git_stdout(
        root,
        &["check-ignore", "-z", "--stdin"],
        Some(input.as_bytes()),
        deadline,
    ) else {
        return BTreeSet::new();
    };
    stdout
        .split('\0')
        .filter(|value| !value.is_empty())
        .map(|value| value.trim_end_matches('/').to_owned())
        .collect()
}

/// Path of `root` relative to the repository root, with a trailing slash (empty at the top).
fn repo_prefix(root: &Path, deadline: Instant) -> Option<String> {
    git_stdout(root, &["rev-parse", "--show-prefix"], None, deadline)
        .map(|value| value.trim_end_matches(['\n', '\r']).to_owned())
}

fn parse_status(stdout: &str, prefix: &str) -> BTreeMap<String, GitStatus> {
    let mut entries = BTreeMap::new();
    let mut tokens = stdout.split('\0').filter(|token| !token.is_empty());
    while let Some(token) = tokens.next() {
        if token.len() < 4 {
            continue;
        }
        let (code, path) = token.split_at(2);
        let status = classify(code);
        // Rename and copy records carry their source path in the next NUL-separated token.
        if matches!(status, GitStatus::Renamed) {
            tokens.next();
        }
        let Some(relative) = path
            .strip_prefix(' ')
            .and_then(|path| path.strip_prefix(prefix))
        else {
            continue;
        };
        let relative = relative.trim_end_matches('/');
        // The empty path is the workspace itself, which Git reports when it is a new directory.
        if !relative.is_empty() || status == GitStatus::Untracked {
            entries.insert(relative.to_owned(), status);
        }
    }
    entries
}

fn classify(code: &str) -> GitStatus {
    let mut chars = code.chars();
    let index = chars.next().unwrap_or(' ');
    let tree = chars.next().unwrap_or(' ');
    if code == "??" {
        return GitStatus::Untracked;
    }
    if index == 'U' || tree == 'U' || code == "AA" || code == "DD" {
        return GitStatus::Conflicted;
    }
    if index == 'R' || tree == 'R' || index == 'C' || tree == 'C' {
        return GitStatus::Renamed;
    }
    if index == 'A' || tree == 'A' {
        return GitStatus::Added;
    }
    if index == 'D' || tree == 'D' {
        return GitStatus::Deleted;
    }
    GitStatus::Modified
}

fn git_stdout(
    cwd: &Path,
    args: &[&str],
    stdin: Option<&[u8]>,
    deadline: Instant,
) -> Option<String> {
    let remaining = deadline.checked_duration_since(Instant::now())?;
    // Git is optional decoration. Reuse finite-command ownership so a stuck
    // fsmonitor (including descendants holding pipes open) cannot trap browsing.
    let output = cccc_runtime::capture_command_blocking(
        cccc_runtime::background_command("git")
            .args(args)
            .env("GIT_OPTIONAL_LOCKS", "0")
            .current_dir(cwd),
        stdin,
        remaining,
        8 * 1024 * 1024,
    )
    .ok()?;
    if output.stdout_truncated {
        return None;
    }
    // `check-ignore` exits 1 when nothing matched, which is a valid empty answer.
    if !output.status.success() && output.stdout.is_empty() {
        return None;
    }
    String::from_utf8(output.stdout).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn porcelain_stream_keeps_statuses_paths_and_rename_boundaries_in_each_scope() {
        use GitStatus::{Added, Conflicted, Deleted, Modified, Renamed, Untracked};
        let stream = concat!(
            " M src/lib.rs\0?? notes/\0A  added.rs\0 D gone.rs\0UU merge.rs\0",
            " M  leading.txt\0?? trailing.txt \0 M sub/dir/ nested.txt \0",
            "R  docs/new.md\0docs/old.md\0 R moved.md\0 M phantom.rs\0 M keep.rs\0",
            " M sub/dir/kept.rs\0 M other/skipped.rs\0",
        );
        let root = parse_status(stream, "");
        let expected = [
            ("src/lib.rs", Modified),
            ("notes", Untracked),
            ("added.rs", Added),
            ("gone.rs", Deleted),
            ("merge.rs", Conflicted),
            (" leading.txt", Modified),
            ("trailing.txt ", Untracked),
            ("sub/dir/ nested.txt ", Modified),
            ("docs/new.md", Renamed),
            ("moved.md", Renamed),
            ("keep.rs", Modified),
            ("sub/dir/kept.rs", Modified),
            ("other/skipped.rs", Modified),
        ];
        assert_eq!(root, expected.map(|(p, s)| (p.to_owned(), s)).into());
        // A rename's old path can itself look like a complete status record.
        // Neither that record nor entries outside this scope belong in the result.
        let scoped = parse_status(stream, "sub/dir/");
        assert_eq!(
            scoped,
            [
                (" nested.txt ".to_owned(), Modified),
                ("kept.rs".to_owned(), Modified)
            ]
            .into()
        );
    }
}
