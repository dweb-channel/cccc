//! Claude Code refuses background sessions in a workspace whose trust prompt was never
//! accepted, and a detached `--bg` launch has no terminal to accept it in.

use super::confirmation::ConfirmationLaunch;
use std::fmt;
use std::io;
use std::path::{Path, PathBuf};

/// Prefix of Claude Code's refusal, printed before any session exists.
const REFUSAL: &str = "Workspace not trusted";

#[derive(Debug)]
pub(crate) struct WorkspaceUntrusted {
    pub(crate) workspace: PathBuf,
    launch: ConfirmationLaunch,
}

impl WorkspaceUntrusted {
    pub(super) fn from_refusal(
        detail: &str,
        workspace: &Path,
        launch: ConfirmationLaunch,
    ) -> Option<io::Error> {
        detail.contains(REFUSAL).then(|| {
            io::Error::new(
                io::ErrorKind::PermissionDenied,
                Self {
                    workspace: workspace.to_path_buf(),
                    launch,
                },
            )
        })
    }
}

impl fmt::Display for WorkspaceUntrusted {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "Claude Code has not trusted the workspace '{}'. Open Claude interactively in that workspace, review the trust prompt, and retry when ready. Configured executable: '{}'; resolved settings directory: '{}'. Trusting a parent folder does not cover a separate Git repository.{}",
            self.workspace.display(),
            self.launch.executable,
            self.launch.config_dir.display(),
            self.launch.config_dir_hint()
        )
    }
}

impl std::error::Error for WorkspaceUntrusted {}

pub(crate) fn untrusted_workspace(error: &io::Error) -> Option<&Path> {
    error
        .get_ref()
        .and_then(|inner| inner.downcast_ref::<WorkspaceUntrusted>())
        .map(|untrusted| untrusted.workspace.as_path())
}

pub(super) fn confirmation_launch(error: &io::Error) -> Option<&ConfirmationLaunch> {
    error
        .get_ref()?
        .downcast_ref::<WorkspaceUntrusted>()
        .map(|refusal| &refusal.launch)
}
