use super::*;

fn shell(script: &str) -> Command {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", script]);
    command
}

#[tokio::test]
async fn successful_exit_revokes_descendants_and_preserves_parent_output() {
    let started = std::time::Instant::now();
    let output = capture_command(
        &mut shell("sleep 3 & printf done"),
        None,
        Duration::from_secs(1),
        1024,
    )
    .await
    .expect("parent output");
    assert_eq!(output.stdout, b"done");
    assert!(output.status.success());
    assert!(started.elapsed() < Duration::from_secs(1));
}

#[tokio::test]
async fn creation_evidence_preserves_missing_program_and_legacy_os_errors() {
    let temp = tempfile::tempdir().expect("tempdir");
    let missing = temp.path().join("absent");
    let error = capture_command_with_start_evidence(
        &mut Command::new(&missing),
        None,
        Duration::from_secs(1),
        1024,
    )
    .await
    .expect_err("missing program");
    let CommandError::NotStarted(error) = error else {
        panic!("no child was created for the missing program");
    };
    assert_eq!(error.kind(), io::ErrorKind::NotFound);
    assert_eq!(error.raw_os_error(), Some(nix::libc::ENOENT));
    let legacy = capture_command(
        &mut Command::new(&missing),
        None,
        Duration::from_secs(1),
        1024,
    )
    .await
    .expect_err("legacy capture error");
    assert_eq!(legacy.raw_os_error(), error.raw_os_error());
    assert_eq!(legacy.to_string(), error.to_string());
    let legacy =
        OwnedProcessTree::spawn(&mut Command::new(missing)).expect_err("legacy spawn error");
    assert_eq!(legacy.raw_os_error(), error.raw_os_error());
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn creation_evidence_labels_kernel_argument_rejection_as_not_started() {
    let mut command = shell("printf must-not-run");
    command.arg("x".repeat(8 * 1024 * 1024));
    let error =
        capture_command_with_start_evidence(&mut command, None, Duration::from_secs(1), 1024)
            .await
            .expect_err("kernel argument limit");
    let CommandError::NotStarted(error) = error else {
        panic!("exec rejected argv without running the command");
    };
    assert_eq!(error.raw_os_error(), Some(nix::libc::E2BIG));
}

#[cfg(target_os = "linux")]
#[test]
fn repeated_completion_timeout_and_cancellation_release_processes_and_pipes() {
    const CHILD: &str = "CCCC_TEST_COMMAND_CAPTURE_LIFECYCLE";
    if std::env::var_os(CHILD).is_none() {
        let output = Command::new(std::env::current_exe().expect("test binary"))
            .args(["--exact", "command_output::tests::repeated_completion_timeout_and_cancellation_release_processes_and_pipes", "--nocapture"])
            .env(CHILD, "1").output().expect("isolated capture fixture");
        assert!(
            output.status.success(),
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime");
    runtime.block_on(async {
        capture_command(
            &mut shell("printf warm"),
            None,
            Duration::from_secs(1),
            1024,
        )
        .await
        .expect("warm up");
        let descriptors = || std::fs::read_dir("/proc/self/fd").expect("fds").count();
        let baseline = descriptors();
        for _ in 0..30 {
            let completed = capture_command(
                &mut shell("printf done; printf err >&2"),
                None,
                Duration::from_secs(1),
                1024,
            )
            .await
            .expect("completed capture");
            assert_eq!(completed.stdout, b"done");
            let timed_out = capture_command(
                &mut shell("sleep 3 & wait"),
                None,
                Duration::from_millis(10),
                1024,
            )
            .await
            .expect_err("timeout");
            assert_eq!(timed_out.kind(), io::ErrorKind::TimedOut);
            assert!(
                tokio::time::timeout(
                    Duration::from_millis(10),
                    capture_command(
                        &mut shell("sleep 3 & wait"),
                        None,
                        Duration::from_secs(1),
                        1024
                    )
                )
                .await
                .is_err()
            );
            assert!(
                std::fs::read_to_string("/proc/thread-self/children")
                    .expect("children")
                    .trim()
                    .is_empty(),
                "child process was not reaped"
            );
            assert_eq!(descriptors(), baseline, "pipe or reactor descriptor leaked");
        }
        println!(
            "30 rounds / 90 commands: descriptors {baseline} -> {}, no unreaped children",
            descriptors()
        );
    });
}
