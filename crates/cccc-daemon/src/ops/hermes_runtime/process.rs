use serde_json::{Value, json};
use std::io;
use std::path::Path;
use std::time::Duration;

pub(super) fn run(
    executable: &Path,
    argv: &[String],
    cwd: Option<&Path>,
    input: Option<&str>,
    env: &[(&str, String)],
    timeout: Duration,
) -> io::Result<Value> {
    let mut command = cccc_runtime::background_command(executable);
    command.args(argv);
    if let Some(cwd) = cwd {
        command.current_dir(cwd);
    }
    for (key, value) in env {
        command.env(key, value);
    }
    let output = cccc_runtime::capture_command_blocking(
        &mut command,
        input.map(str::as_bytes),
        timeout,
        2_000_000,
    )?;
    if output.stdout_truncated || output.stderr_truncated {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Hermes command output exceeds 2000000 bytes per stream",
        ));
    }
    Ok(json!({
        "returncode":output.status.code().unwrap_or(-1),
        "stdout":String::from_utf8_lossy(&output.stdout),
        "stderr":String::from_utf8_lossy(&output.stderr)
    }))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn command_timeout_terminates_stalled_hermes_processes() {
        let temp = tempfile::tempdir().expect("tempdir");
        let marker = temp.path().join("descendant-finished");
        let error = run(
            Path::new("/bin/sh"),
            &[
                "-c".into(),
                "(sleep 1; printf done > \"$CCCC_TIMEOUT_MARKER\") & wait".into(),
            ],
            None,
            None,
            &[("CCCC_TIMEOUT_MARKER", marker.to_string_lossy().into_owned())],
            Duration::from_millis(50),
        )
        .expect_err("timeout");
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        std::thread::sleep(Duration::from_millis(1_200));
        assert!(
            !marker.exists(),
            "timed-out Hermes descendant was left running"
        );
    }
}
