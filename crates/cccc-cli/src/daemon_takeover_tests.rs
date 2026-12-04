use super::{command_line_is_cccc_daemon_host, unresponsive_daemon_report};
use cccc_core::HomeLayout;

fn home() -> (tempfile::TempDir, HomeLayout) {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize home");
    (temp, home)
}

#[test]
fn nothing_else_is_a_takeover_target() {
    for command in [
        "/Users/dev/.local/bin/cccc mcp",
        "cccc --port 8080 mcp",
        "cccc daemon stop",
        "cccc daemon status",
        "cccc version",
        "cccc --port 8080 version",
        "cccc --host localhost im status",
        "cccc --web-port=8080 daemon stop",
        "cccc --port 8080 --help",
        "cccc update",
        "cccc update --check",
        "cccc update --recover /home/dev/.cccc/update/0123456789abcdef0123456789abcdef",
        "cccc web --help",
        "cccc --unknown web",
        "cccc --port invalid web",
        "cccc --host 'unterminated",
        "/usr/bin/tail -f cccc daemon run",
        "/usr/bin/python3 server.py",
        r#""C:\unterminated\cccc.exe daemon run"#,
        "",
    ] {
        assert!(!command_line_is_cccc_daemon_host(command), "{command}");
    }
}

#[test]
fn the_unresponsive_report_admits_it_cannot_tell_busy_from_stuck() {
    let (_temp, home) = home();
    let report = unresponsive_daemon_report(&home, Some(4242));
    assert!(report.contains("PID 4242"), "{report}");
    assert!(report.contains("ccccd.lock"), "{report}");
    assert!(report.contains("busy"), "{report}");
    assert!(report.contains("stuck"), "{report}");
    assert!(unresponsive_daemon_report(&home, None).contains("unknown PID"));
}
