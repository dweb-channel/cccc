use serde_json::json;

#[cfg(unix)]
#[test]
fn rejects_symlink_escape() {
    use std::os::unix::fs::symlink;
    let temp = tempfile::tempdir().expect("tempdir");
    symlink("/tmp", temp.path().join("outside")).expect("symlink");
    assert!(crate::repo::resolve(temp.path(), "outside", false).is_err());
}

#[test]
fn multi_replace_validates_every_edit_before_writing_and_honors_counts() {
    let temp = tempfile::tempdir().expect("fixture operation");
    let path = temp.path().join("a");
    std::fs::write(&path, "one two two\n").expect("fixture operation");
    let args = json!({"path":"a","replacements":[{"old_text":"one","new_text":"changed"},{"old_text":"missing","new_text":"wrong"}]});
    assert!(
        crate::repo::call(
            temp.path(),
            "multi_replace",
            args.as_object().expect("fixture operation")
        )
        .is_err()
    );
    assert_eq!(
        std::fs::read_to_string(&path).expect("fixture operation"),
        "one two two\n"
    );
    let replace = json!({"path":"a","old_text":"two","new_text":"three","replace_all":true,"expected_replacements":3});
    assert!(
        crate::repo::call(
            temp.path(),
            "replace",
            replace.as_object().expect("fixture operation")
        )
        .is_err()
    );
    let args = json!({"path":"a","replacements":[{"old_text":"one","new_text":"changed"},{"old_text":"two","new_text":"three","replace_all":true,"expected_replacements":2}]});
    crate::repo::call(
        temp.path(),
        "multi_replace",
        args.as_object().expect("fixture operation"),
    )
    .expect("fixture operation");
    assert_eq!(
        std::fs::read_to_string(&path).expect("fixture operation"),
        "changed three three\n"
    );
}

#[cfg(unix)]
#[test]
fn exact_edits_preserve_executable_mode_and_read_hash_covers_the_whole_file() {
    use sha2::{Digest, Sha256};
    use std::os::unix::fs::PermissionsExt;
    let temp = tempfile::tempdir().expect("fixture operation");
    let path = temp.path().join("run.sh");
    let source = "#!/bin/sh\r\necho before\r\n";
    std::fs::write(&path, source).expect("fixture operation");
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755))
        .expect("fixture operation");
    let args = json!({"path":"run.sh","start_line":2,"end_line":2});
    let read = crate::repo::call(
        temp.path(),
        "read",
        args.as_object().expect("fixture operation"),
    )
    .expect("fixture operation");
    assert_eq!(
        read["sha256"],
        format!("{:x}", Sha256::digest(source.as_bytes()))
    );
    let edit = json!({"path":"run.sh","old_text":"before","new_text":"after","expected_sha256":read["sha256"]});
    crate::repo::call(
        temp.path(),
        "replace",
        edit.as_object().expect("fixture operation"),
    )
    .expect("fixture operation");
    assert_eq!(
        std::fs::metadata(&path)
            .expect("fixture operation")
            .permissions()
            .mode()
            & 0o777,
        0o755
    );
    assert_eq!(
        std::fs::read_to_string(&path).expect("fixture operation"),
        "#!/bin/sh\r\necho after\r\n"
    );
}

#[test]
fn explicit_empty_content_and_deletion_replacements_are_supported() {
    let temp = tempfile::tempdir().expect("fixture operation");
    let args = json!({"path":"empty","content":""});
    crate::repo::call(
        temp.path(),
        "write",
        args.as_object().expect("fixture operation"),
    )
    .expect("fixture operation");
    std::fs::write(temp.path().join("a"), "remove-me").expect("fixture operation");
    let edit = json!({"path":"a","old_text":"remove-me","new_text":""});
    crate::repo::call(
        temp.path(),
        "replace",
        edit.as_object().expect("fixture operation"),
    )
    .expect("fixture operation");
    assert_eq!(
        std::fs::read(temp.path().join("a")).expect("fixture operation"),
        b""
    );
    let missing = json!({"path":"a","old_text":"anything"});
    assert!(
        crate::repo::call(
            temp.path(),
            "replace",
            missing.as_object().expect("fixture operation")
        )
        .is_err()
    );
}
