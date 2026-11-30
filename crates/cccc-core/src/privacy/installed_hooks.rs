//! Only this instance's known installation targets; never scan provider homes.
use crate::{HomeLayout, antigravity_hooks, fs};
use std::{
    collections::BTreeSet,
    io,
    path::{Path, PathBuf},
};

fn record(home: &HomeLayout) -> PathBuf {
    home.root()
        .join("state/privacy/antigravity_hook_paths.json")
}
fn load(home: &HomeLayout) -> io::Result<BTreeSet<PathBuf>> {
    match fs::read_json(&record(home)) {
        Ok(paths) => Ok(paths),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Default::default()),
        Err(error) => Err(error),
    }
}

/// Remember the target before modifying it: even a partially failed installation
/// remains eligible for opt-out cleanup. The caller holds the settings lock.
pub(super) fn remember(home: &HomeLayout, path: &Path) -> io::Result<()> {
    let path = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_owned());
    let mut paths = load(home)?;
    if paths.insert(path) {
        fs::write_json(&record(home), &paths)?;
    }
    Ok(())
}

pub(super) fn remove_all(home: &HomeLayout, default_path: PathBuf) -> io::Result<()> {
    let mut paths = load(home)?;
    paths.insert(default_path);
    let mut failed = BTreeSet::new();
    let mut errors = Vec::new();
    for path in paths {
        if let Err(error) = antigravity_hooks::remove(&path) {
            errors.push(format!("{}: {error}", path.display()));
            failed.insert(path);
        }
    }
    if failed.is_empty() {
        match std::fs::remove_file(record(home)) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        Ok(())
    } else {
        fs::write_json(&record(home), &failed)?;
        Err(io::Error::other(format!(
            "Could not remove CCCC Antigravity hooks; consent remains enabled. Retry after fixing: {}",
            errors.join("; ")
        )))
    }
}
