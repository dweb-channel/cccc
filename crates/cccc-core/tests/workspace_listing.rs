use cccc_core::workspace::{self, ListOptions};
use cccc_core::workspace_git::GitStatus;
use std::path::Path;
use std::process::Command;
#[path = "support/workspace_fixture.rs"]
mod workspace_fixture;
use workspace_fixture::fixture;

fn git(repo: &Path, args: &[&str]) {
    let status = Command::new("git")
        .args(args)
        .current_dir(repo)
        .env("GIT_AUTHOR_NAME", "cccc")
        .env("GIT_AUTHOR_EMAIL", "cccc@example.com")
        .env("GIT_COMMITTER_NAME", "cccc")
        .env("GIT_COMMITTER_EMAIL", "cccc@example.com")
        .output()
        .expect("git");
    assert!(status.status.success(), "git {args:?} failed");
}

fn names(items: &[workspace::Entry]) -> Vec<String> {
    items.iter().map(|item| item.name.clone()).collect()
}

#[test]
fn listings_filter_git_plumbing_and_roll_up_changes_at_each_directory() {
    let fixture = fixture();
    let repo = &fixture.repo;
    git(repo, &["init", "-q"]);
    std::fs::write(repo.join(".gitignore"), "build/\n*.log\n").expect("gitignore");
    std::fs::create_dir_all(repo.join("src/deep/deeper")).expect("deep");
    let nested = repo.join("src/deep/deeper/inner.rs");
    std::fs::write(&nested, "fn a() {}\n").expect("inner");
    git(repo, &["add", "."]);
    git(repo, &["commit", "-qm", "base"]);
    std::fs::write(&nested, "fn b() {}\n").expect("nested edit");
    std::fs::write(repo.join("src/lib.rs"), "fn main() { /* edit */ }\n").expect("edit");
    std::fs::write(repo.join("fresh.txt"), "new\n").expect("fresh");
    std::fs::create_dir_all(repo.join("build")).expect("build");
    std::fs::write(repo.join("debug.log"), "noise\n").expect("log");

    let root = workspace::list(&fixture.group, "", ListOptions::default()).expect("root");
    let visible = names(&root.items);
    assert!(visible.contains(&"src".to_owned()));
    assert!(visible.contains(&".gitignore".to_owned()));
    for hidden in [".git", "build", "debug.log"] {
        assert!(
            !visible.iter().any(|name| name == hidden),
            "{hidden} in {visible:?}"
        );
    }
    let src = root.items.iter().find(|i| i.name == "src").expect("src");
    assert_eq!(src.git_status, None);
    assert!(src.git_dirty_descendant);
    assert_eq!(
        root.items
            .iter()
            .find(|i| i.name == "fresh.txt")
            .expect("fresh")
            .git_status,
        Some(GitStatus::Untracked)
    );

    let shown =
        workspace::list(&fixture.group, "", ListOptions { show_ignored: true }).expect("ignored");
    assert!(
        shown
            .items
            .iter()
            .find(|i| i.name == "build")
            .expect("build")
            .ignored
    );
    assert!(shown.items.iter().any(|i| i.name == "debug.log"));
    assert!(!shown.items.iter().any(|i| i.name == ".git"));

    let inner = workspace::list(&fixture.group, "src", ListOptions::default()).expect("src list");
    assert_eq!(inner.path, "src");
    assert_eq!(inner.parent.as_deref(), Some(""));
    assert_eq!(
        inner
            .items
            .iter()
            .find(|i| i.name == "lib.rs")
            .expect("lib")
            .git_status,
        Some(GitStatus::Modified)
    );
    let deep = inner.items.iter().find(|i| i.name == "deep").expect("deep");
    assert_eq!(deep.git_status, None);
    assert!(
        deep.git_dirty_descendant,
        "nested listing must see its deeper edit"
    );
}

#[cfg(unix)]
#[test]
fn slow_git_hook_times_out_without_trapping_files_or_leaving_descendants() {
    use std::os::unix::fs::PermissionsExt;
    let fixture = fixture();
    git(&fixture.repo, &["init", "-q"]);
    git(&fixture.repo, &["add", "."]);
    let hook = fixture.repo.join(".git/slow-monitor");
    let escaped = fixture.repo.to_string_lossy().replace("'", "'\"'\"'");
    std::fs::write(&hook, format!("#!/bin/sh\n(sleep 5; touch '{escaped}/leaked-hook') &\nwait\nprintf 'token\\000/\\000'\n"))
        .expect("write hook");
    std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o700))
        .expect("hook permissions");
    git(
        &fixture.repo,
        &[
            "config",
            "core.fsmonitor",
            hook.to_str().expect("hook path"),
        ],
    );
    let started = std::time::Instant::now();
    let listing =
        workspace::list(&fixture.group, "", ListOptions::default()).expect("base listing survives");
    assert!(started.elapsed() < std::time::Duration::from_secs(4));
    assert!(names(&listing.items).contains(&"src".to_owned()));
    assert!(listing.items.iter().all(|entry| entry.git_status.is_none()));
    std::thread::sleep(std::time::Duration::from_secs(4));
    assert!(
        !fixture.repo.join("leaked-hook").exists(),
        "owned descendants must be terminated"
    );
}

#[cfg(unix)]
#[test]
fn listing_identifies_links_without_leaking_external_target_metadata() {
    use cccc_core::workspace::EntryUnavailable;
    use std::os::unix::fs::symlink;
    let fixture = fixture();
    let outside = fixture.repo.parent().expect("parent").join("external");
    std::fs::create_dir(&outside).expect("outside directory");
    let _socket = std::os::unix::net::UnixListener::bind(fixture.repo.join("socket"))
        .expect("fixture socket");
    for (target, name) in [
        (fixture.repo.join("src/lib.rs"), "file-link"),
        (fixture.repo.join("src"), "dir-link"),
        (outside.clone(), "outside-link"),
        (outside.join("missing"), "missing-link"),
        (fixture.repo.join("loop-link"), "loop-link"),
    ] {
        symlink(target, fixture.repo.join(name)).expect("link");
    }
    let listing = workspace::list(&fixture.group, "", ListOptions::default()).expect("list");
    let find = |name| {
        listing
            .items
            .iter()
            .find(|item| item.name == name)
            .expect("entry")
    };
    let file = find("file-link");
    assert!(file.is_symlink);
    assert!(!file.is_dir);
    assert_eq!(file.size, Some(13));
    assert_eq!(file.unavailable, None);
    assert!(find("dir-link").is_dir);
    assert!(find("dir-link").is_symlink);
    assert!(!find("src").is_symlink);
    assert_eq!(
        find("socket").unavailable,
        Some(EntryUnavailable::Unsupported)
    );
    assert_eq!(find("socket").size, None);
    for (name, reason) in [
        ("outside-link", EntryUnavailable::OutsideScope),
        ("missing-link", EntryUnavailable::Missing),
        ("loop-link", EntryUnavailable::Unreadable),
    ] {
        let item = find(name);
        assert!(item.is_symlink);
        assert_eq!(item.unavailable, Some(reason));
        assert!(!item.is_dir);
        assert_eq!(item.size, None);
        assert_eq!(item.mime_type, None);
    }
    std::fs::remove_file(fixture.repo.join("missing-link")).expect("remove link");
    symlink(fixture.repo.join("src"), fixture.repo.join("missing-link")).expect("repair link");
    let refreshed = workspace::list(&fixture.group, "", ListOptions::default()).expect("refresh");
    let repaired = refreshed
        .items
        .iter()
        .find(|item| item.name == "missing-link")
        .expect("repaired");
    assert!(repaired.is_dir);
    assert_eq!(repaired.unavailable, None);
}

// APFS refuses to create non-UTF-8 file names, so this can only run where the
// filesystem accepts raw bytes.
#[cfg(all(unix, not(target_os = "macos")))]
#[test]
fn non_utf8_names_and_link_targets_never_alias_another_utf8_filename() {
    use std::os::unix::{ffi::OsStrExt, fs::symlink};
    let f = fixture();
    let raw = std::ffi::OsStr::from_bytes(b"name-\xff.txt");
    std::fs::write(f.repo.join(raw), "unrepresentable").expect("raw filename");
    std::fs::write(f.repo.join("name-\u{fffd}.txt"), "different file").expect("neighbor");
    let result = workspace::list(&f.group, "", ListOptions { show_ignored: true });
    assert_eq!(
        result.expect_err("no lossy actionable paths").kind(),
        std::io::ErrorKind::InvalidData
    );
    symlink(raw, f.repo.join("alias.txt")).expect("link");
    assert!(
        workspace::read_file(&f.group, "alias.txt").is_err(),
        "canonical identity must be representable exactly"
    );
    workspace::delete_entry(&f.group, "alias.txt").expect("the link itself can still be removed");
    assert!(
        f.repo.join(raw).exists(),
        "removing a link leaves its target intact"
    );
    assert_eq!(
        std::fs::read_to_string(f.repo.join("name-\u{fffd}.txt")).expect("neighbor intact"),
        "different file"
    );
}

#[test]
fn untracked_status_survives_reattaching_at_the_new_directory() {
    let mut fixture = fixture();
    git(&fixture.repo, &["init", "-q"]);
    git(&fixture.repo, &["add", "."]);
    git(&fixture.repo, &["commit", "-qm", "base"]);
    std::fs::write(fixture.repo.join(".gitignore"), "*.log\n").expect("gitignore");
    let fresh = fixture.repo.join("fresh");
    std::fs::create_dir_all(fresh.join("inner")).expect("fresh");
    std::fs::write(fresh.join("a.txt"), "a\n").expect("a");
    std::fs::write(fresh.join("inner/b.txt"), "b\n").expect("b");
    std::fs::write(fresh.join("noise.log"), "noise\n").expect("log");

    let root = workspace::list(&fixture.group, "", ListOptions::default()).expect("root");
    assert_eq!(
        root.items
            .iter()
            .find(|i| i.name == "fresh")
            .expect("fresh")
            .git_status,
        Some(GitStatus::Untracked)
    );
    let from_parent = workspace::list(&fixture.group, "fresh", ListOptions { show_ignored: true })
        .expect("fresh list before the ignore rule is committed");
    git(&fixture.repo, &["add", ".gitignore"]);
    git(&fixture.repo, &["commit", "-qm", "track ignore rules"]);
    fixture.group.scopes[0].url = fresh
        .canonicalize()
        .expect("scope")
        .to_string_lossy()
        .into_owned();
    let from_scope = workspace::list(&fixture.group, "", ListOptions { show_ignored: true })
        .expect("fresh as the workspace root");
    for (view, listing) in [
        ("relative directory", from_parent),
        ("attached root", from_scope),
    ] {
        for (name, status) in [
            ("a.txt", Some(GitStatus::Untracked)),
            ("inner", Some(GitStatus::Untracked)),
            ("noise.log", None),
        ] {
            assert_eq!(
                listing
                    .items
                    .iter()
                    .find(|i| i.name == name)
                    .expect(name)
                    .git_status,
                status,
                "{view}: {name}"
            );
        }
    }
}
