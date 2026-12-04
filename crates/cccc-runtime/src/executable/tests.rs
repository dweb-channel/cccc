use super::windows::{runs_cmd_in_prefixed_directory, wrap_resolved_command};
use super::{prepare_pty_command_for, resolve_executable};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

#[test]
fn windows_resolution_skips_extensionless_shim_and_follows_pathext_order() {
    let temp = tempfile::tempdir().expect("tempdir");
    fs::write(temp.path().join("claude"), "#!/bin/sh").expect("shim");
    fs::write(temp.path().join("claude.cmd"), "@echo off").expect("cmd shim");
    fs::write(temp.path().join("claude.exe"), "binary").expect("exe shim");

    assert_eq!(
        resolve_executable(
            "claude",
            Some(&temp.path().display().to_string()),
            true,
            Some(".CMD;.EXE")
        ),
        Some(temp.path().join("claude.cmd"))
    );
    fs::remove_file(temp.path().join("claude.cmd")).expect("remove cmd");
    assert_eq!(
        resolve_executable(
            "claude",
            Some(&temp.path().display().to_string()),
            true,
            Some(".CMD;.EXE")
        ),
        Some(temp.path().join("claude.exe"))
    );
}

#[test]
fn windows_resolution_does_not_restore_extensions_excluded_by_pathext() {
    let temp = tempfile::tempdir().expect("tempdir");
    fs::write(temp.path().join("tool.exe"), "binary").expect("exe");

    assert_eq!(
        resolve_executable(
            "tool",
            Some(&temp.path().display().to_string()),
            true,
            Some(".CMD")
        ),
        None
    );
}

#[test]
#[allow(clippy::type_complexity)]
fn windows_batch_wrapping_escapes_the_program_and_arguments_after_call() {
    let cases: &[(&str, &[&str], &str, Option<&str>, &[&str])] = &[
        (
            "configured command processor",
            &["claude", "--version"],
            r"C:\Program Files\npm\claude.cmd",
            Some(r"C:\Windows\System32\cmd.exe"),
            &[
                r"C:\Windows\System32\cmd.exe",
                "/D",
                "/S",
                "/C",
                "call",
                r"C:\Program Files\npm\claude.cmd",
                "--version",
            ],
        ),
        (
            "argument escaping",
            &["tool", "two words", "left&right", "%PATH%", ""],
            r"C:\Program Files\tools\tool.bat",
            None,
            &[
                "cmd.exe",
                "/D",
                "/S",
                "/C",
                "call",
                r"C:\Program Files\tools\tool.bat",
                "two words",
                "left^&right",
                "%%PATH%%",
                "",
            ],
        ),
        (
            "program escaping",
            &["tool", "--version"],
            r"C:\tools&more\actor.cmd",
            None,
            &[
                "cmd.exe",
                "/D",
                "/S",
                "/C",
                "call",
                r"C:\tools^&more\actor.cmd",
                "--version",
            ],
        ),
    ];
    for &(case, args, path, comspec, expected) in cases {
        let args = args.iter().map(|arg| (*arg).to_owned()).collect::<Vec<_>>();
        assert_eq!(
            wrap_resolved_command(&args, Path::new(path), true, comspec),
            expected,
            "{case}"
        );
    }
}

#[test]
fn windows_refuses_cmd_only_in_a_directory_that_keeps_a_prefix() {
    let cmd = r"C:\Windows\System32\cmd.exe";
    let shim = wrap_resolved_command(
        &["claude".into()],
        Path::new(r"C:\npm\claude.cmd"),
        true,
        Some(cmd),
    );
    let prefixed = [
        r"\\?\UNC\wsl.localhost\Ubuntu\home\demo",
        r"\\server\share\demo",
        r"\\?\C:\work\aux",
    ];
    for command in [vec![cmd.to_owned(), "/k".into()], vec!["CMD".into()], shim] {
        for cwd in prefixed {
            assert!(
                runs_cmd_in_prefixed_directory(&command, Path::new(cwd), true),
                "{command:?} in {cwd}"
            );
            assert!(!runs_cmd_in_prefixed_directory(
                &command,
                Path::new(cwd),
                false
            ));
        }
        assert!(!runs_cmd_in_prefixed_directory(
            &command,
            Path::new(r"C:\work\demo"),
            true
        ));
    }
    let other = [r"C:\tools\codex.exe".to_owned()];
    for cwd in prefixed {
        assert!(!runs_cmd_in_prefixed_directory(
            &other,
            Path::new(cwd),
            true
        ));
    }
}

#[test]
fn windows_actor_environment_keys_are_case_insensitive() {
    let temp = tempfile::tempdir().expect("tempdir");
    let inherited = temp.path().join("inherited");
    let custom = temp.path().join("custom");
    fs::create_dir_all(&inherited).expect("inherited directory");
    fs::create_dir_all(&custom).expect("custom directory");
    fs::write(inherited.join("actor.exe"), "wrong executable").expect("inherited actor");
    fs::write(custom.join("actor.cmd"), "@echo off").expect("custom actor");

    let command = prepare_pty_command_for(
        &["actor".into(), "--version".into()],
        &BTreeMap::from([
            ("PATH".into(), inherited.display().to_string()),
            ("Path".into(), custom.display().to_string()),
            ("PATHEXT".into(), ".EXE".into()),
            ("pathext".into(), ".CMD".into()),
            ("COMSPEC".into(), r"C:\wrong\cmd.exe".into()),
            ("ComSpec".into(), r"C:\Windows\System32\cmd.exe".into()),
        ]),
        true,
    );

    assert_eq!(
        command,
        [
            r"C:\Windows\System32\cmd.exe".to_owned(),
            "/D".into(),
            "/S".into(),
            "/C".into(),
            "call".into(),
            custom.join("actor.cmd").display().to_string(),
            "--version".into(),
        ]
    );
}

#[test]
fn windows_native_stdio_resolution_preserves_acp_arguments_and_prefers_pathext_shims() {
    for runtime in ["copilot", "devin", "cursor-agent"] {
        let temp = tempfile::tempdir().expect("shim directory");
        fs::write(temp.path().join(runtime), "shell shim").expect("extensionless shim");
        fs::write(temp.path().join(format!("{runtime}.cmd")), "@echo off").expect("npm shim");
        let args = vec![
            runtime.to_owned(),
            "--acp".into(),
            "--additional-mcp-config".into(),
            r#"{"mcpServers":{"cccc":{"args":["two words","literal%value&data"]}}}"#.into(),
        ];
        let env = BTreeMap::from([
            ("Path".into(), temp.path().display().to_string()),
            ("pathext".into(), ".CMD;.EXE".into()),
        ]);
        let resolved = super::resolve_command_executable_for(&args, &env, true);
        assert_eq!(
            resolved[0],
            temp.path()
                .join(format!("{runtime}.cmd"))
                .display()
                .to_string()
        );
        assert_eq!(
            &resolved[1..],
            &args[1..],
            "std::Command owns batch argument quoting"
        );
    }
}
