//! Instance-user consent for optional runtime integrations.
use crate::{HomeLayout, settings};
mod installed_hooks;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    io,
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PrivacySettings {
    #[serde(default)]
    pub antigravity_hooks: bool,
}

pub fn load(home: &HomeLayout) -> io::Result<PrivacySettings> {
    Ok(settings::load(home)?.privacy)
}

fn hooks_path(cwd: &Path, env: &BTreeMap<String, String>) -> io::Result<PathBuf> {
    cccc_runtime::resolve_antigravity_home(cwd, env, false)
        .map(|home| home.join(".gemini/config/hooks.json"))
        .ok_or_else(|| io::Error::other("Antigravity hooks require a user home directory"))
}

pub fn update(home: &HomeLayout, antigravity_hooks: bool) -> io::Result<PrivacySettings> {
    settings::update(home, |settings| {
        if settings.privacy.antigravity_hooks && !antigravity_hooks {
            let cwd = std::env::current_dir()?;
            installed_hooks::remove_all(home, hooks_path(&cwd, &BTreeMap::new())?)?;
        }
        settings.privacy.antigravity_hooks = antigravity_hooks;
        Ok(settings.privacy.clone())
    })
}

/// The policy check and global installation share the same lock as opt-out, so
/// an already-queued preparation cannot reinstall handlers after removal.
pub fn prepare_antigravity(
    home: &HomeLayout,
    cwd: &Path,
    env: &BTreeMap<String, String>,
) -> io::Result<bool> {
    settings::read_locked(home, |settings| {
        if !settings.privacy.antigravity_hooks {
            return Ok(false);
        }
        let path = hooks_path(cwd, env)?;
        installed_hooks::remember(home, &path)?;
        crate::antigravity_hooks::ensure(&path)?;
        Ok(true)
    })
}
