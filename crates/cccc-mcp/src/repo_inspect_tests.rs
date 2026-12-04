use serde_json::{Value, json};
use sha2::Digest;
use std::path::Path;

fn call(root: &Path, action: &str, args: Value) -> Value {
    crate::repo::call(root, action, args.as_object().expect("arguments")).expect("inspection")
}
fn write(root: &Path, path: &str, text: impl AsRef<[u8]>) {
    let path = root.join(path);
    std::fs::create_dir_all(path.parent().expect("parent")).expect("directory");
    std::fs::write(path, text).expect("file");
}
fn error(root: &Path, action: &str, args: Value) -> String {
    crate::repo::call(root, action, args.as_object().expect("arguments")).expect_err("reject")
}

#[test]
fn scoped_search_filters_case_regex_and_context_match_the_catalog() {
    let t = tempfile::tempdir().expect("workspace");
    let root = t.path();
    write(root, "src/a.rs", "before\nNeedle ONE\nafter\n");
    write(root, "src/b.ts", "Needle TWO\n");
    write(root, "docs/a.rs", "Needle THREE\n");
    write(root, "src/.hidden.rs", "Needle hidden\n");
    let a = call(
        root,
        "search",
        json!({"query":"needle","path":"src","include_globs":["**/*.rs"],"context_lines":1}),
    );
    assert_eq!(a["hits"].as_array().expect("hits").len(), 1);
    assert_eq!(
        a["hits"][0],
        json!({"path":"src/a.rs","line":2,"text":"Needle ONE","before":["before"],"after":["after"]})
    );
    assert_eq!(a["truncated"], false);
    assert_eq!(a["incomplete"], false);
    let b = call(
        root,
        "search",
        json!({"query":"Needle","include_globs":["src/**"],"exclude_globs":["**/*.ts"],"include_hidden":true}),
    );
    assert_eq!(b["hits"].as_array().expect("hits").len(), 2);
    let c = call(
        root,
        "search",
        json!({"query":"needle","case_sensitive":true}),
    );
    assert_eq!(c["hits"], json!([]));
    let d = call(
        root,
        "search",
        json!({"query":"needle [a-z]+","regex":true,"file_path":"src/a.rs"}),
    );
    assert_eq!(d["hits"].as_array().expect("hits").len(), 1);
    assert!(error(root, "search", json!({"query":"[","regex":true})).contains("regex"));
}

#[test]
fn globs_are_workspace_relative_with_portable_separator_and_literal_case() {
    let t = tempfile::tempdir().expect("workspace");
    let r = t.path();
    write(r, "src/top.rs", "x");
    write(r, "src/sub/deep.rs", "x");
    write(r, "src/UPPER.RS", "x");
    let a = call(
        r,
        "search",
        json!({"query":"x","path":"src","include_globs":["src/*.rs"]}),
    );
    assert_eq!(a["hits"].as_array().expect("hits").len(), 1);
    let b = call(
        r,
        "search",
        json!({"query":"x","path":"src","include_globs":["**/*.{rs,RS}"],"exclude_globs":["src/sub/**"]}),
    );
    assert_eq!(b["hits"].as_array().expect("hits").len(), 2);
    assert!(
        error(r, "search", json!({"query":"x","include_globs":["[bad"]}))
            .contains("invalid include_globs")
    );
}

#[test]
fn invalid_inspection_parameters_fail_instead_of_silently_changing_the_query() {
    let t = tempfile::tempdir().expect("workspace");
    let r = t.path();
    write(r, "a", "text");
    for (action, args) in [
        ("read", json!({"path":"a","file_path":"b"})),
        ("read", json!({"path":"a","max_bytes":0})),
        ("read", json!({"path":"a","start_line":3,"end_line":2})),
        ("read", json!({"path":false})),
        ("list_dir", json!({"depth":9})),
        ("list", json!({"offset":0})),
        ("search", json!({"query":"t","case_sensitive":"false"})),
        ("search", json!({"query":"t","limit":501})),
        ("search", json!({"query":"t","include_globs":"*.rs"})),
        ("search", json!({"query":"t","path":"../"})),
        ("search", json!({"query":"t","path":r.to_string_lossy()})),
    ] {
        assert!(!error(r, action, args).is_empty());
    }
}

#[cfg(unix)]
#[test]
fn traversal_does_not_follow_external_links_or_cycles_but_explicit_internal_paths_work() {
    use std::os::unix::fs::symlink;
    let t = tempfile::tempdir().expect("workspace");
    let outside = tempfile::tempdir().expect("outside");
    let r = t.path();
    write(r, "sub/a", "needle");
    write(outside.path(), "secret", "outside-marker");
    symlink(outside.path(), r.join("external")).expect("link");
    symlink(outside.path().join("secret"), r.join("external-file")).expect("link");
    symlink(r, r.join("sub/cycle")).expect("cycle");
    symlink(r.join("sub/a"), r.join("internal-file")).expect("link");
    let search = call(r, "search", json!({"query":"marker"}));
    assert_eq!(search["hits"], json!([]));
    assert_eq!(search["incomplete"], false);
    let internal = call(
        r,
        "search",
        json!({"query":"needle","path":"internal-file"}),
    );
    assert_eq!(internal["hits"].as_array().expect("hits").len(), 1);
    assert!(error(r, "read", json!({"path":"external/secret"})).contains("escapes"));
    assert!(error(r, "search", json!({"query":"marker","path":"external"})).contains("escapes"));
    let listed = call(r, "list_dir", json!({"depth":8}));
    assert!(
        listed["entries"]
            .as_array()
            .expect("entries")
            .iter()
            .any(|e| e["name"] == "external" && e["kind"] == "symlink")
    );
    assert_eq!(listed["scan_truncated"], false);
}

#[test]
fn large_reads_keep_output_bounded_and_directory_scan_limits_are_visible() {
    let t = tempfile::tempdir().expect("workspace");
    let r = t.path();
    write(r, "large", "x".repeat(2_000_000));
    let read = call(r, "read", json!({"path":"large","max_bytes":8}));
    assert_eq!(read["content"], "xxxxxxxx");
    assert_eq!(read["truncated"], true);
    assert_eq!(read["next_start_line"], 1);
    for i in 0..=super::SCAN_ENTRIES {
        write(r, &format!("many/{i:05}"), "");
    }
    let listed = call(r, "list", json!({"path":"many","limit":500}));
    assert_eq!(listed["scan_truncated"], true);
    assert_eq!(listed["next_offset"], Value::Null);
    assert_eq!(listed["incomplete"], true);
    let searched = call(r, "search", json!({"path":"many","query":"absent"}));
    assert_eq!(searched["truncated_reason"], "scan_entries");
    assert_eq!(searched["incomplete"], true);
}

#[cfg(unix)]
#[test]
fn special_files_are_not_opened_as_text() {
    let t = tempfile::tempdir().expect("workspace");
    let status = std::process::Command::new("mkfifo")
        .arg(t.path().join("pipe"))
        .status()
        .expect("mkfifo");
    assert!(status.success());
    assert!(error(t.path(), "read", json!({"path":"pipe"})).contains("regular file"));
    let search = call(t.path(), "search", json!({"query":"anything"}));
    assert_eq!(search["hits"], json!([]));
    assert_eq!(search["incomplete"], false);
}
