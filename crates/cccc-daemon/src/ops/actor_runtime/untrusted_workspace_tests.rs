use super::*;
use std::path::Path;

const REFUSAL: &str = "Workspace not trusted. Run `claude` in /work/app once and accept the trust \
                       prompt, then retry.";

fn refused(workspace: &str) -> OpError {
    launch_error(
        crate::ops::codex_voice_analyst::claude_workspace_refusal(REFUSAL, Path::new(workspace))
            .expect("refusal is recognized"),
    )
}

#[test]
fn only_the_same_untrusted_workspace_absorbs_a_rollback_restart_failure() {
    let original = refused("/work/app");
    assert!(same_untrusted_workspace(&original, &refused("/work/app")));
    // A different workspace, or a different cause, is still a real rollback failure.
    assert!(!same_untrusted_workspace(
        &original,
        &refused("/work/other")
    ));
    assert!(!same_untrusted_workspace(
        &original,
        &OpError::new("io_error", "spawn failed")
    ));
    assert!(!same_untrusted_workspace(
        &OpError::new("io_error", "spawn failed"),
        &original
    ));
}
