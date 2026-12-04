use super::*;

#[test]
fn deleting_document_rejects_unknown_paths_and_unauthorized_actor() {
    let (_temp, home, _store, group_id) = enabled_voice_group();
    let saved = ok(
        &home,
        "assistant_voice_document_save",
        json!({"group_id":group_id,"document_path":"voice/keep.md","content":"keep"}),
    );
    for args in [
        json!({"group_id":group_id,"document_path":"../keep.md"}),
        json!({"group_id":group_id,"document_path":"voice/unknown.md"}),
        json!({"group_id":group_id,"document_path":"voice/keep.md","by":"unknown"}),
    ] {
        assert!(!call(&home, "assistant_voice_document_delete", args).ok);
    }
    assert_eq!(
        std::fs::read_to_string(
            saved.result["document"]["absolute_path"]
                .as_str()
                .expect("serialized document path")
        )
        .expect("read preserved document text"),
        "keep"
    );
}

#[cfg(unix)]
#[test]
fn deleting_document_rejects_a_symlink_without_touching_its_target() {
    let (_temp, home, _store, group_id) = enabled_voice_group();
    let saved = ok(
        &home,
        "assistant_voice_document_save",
        json!({"group_id":group_id,"document_path":"voice/link.md","content":"keep"}),
    );
    let path = std::path::Path::new(
        saved.result["document"]["absolute_path"]
            .as_str()
            .expect("serialized document path"),
    );
    let outside = _temp.path().join("outside.md");
    std::fs::write(&outside, "outside").expect("write fixture bytes");
    std::fs::remove_file(path).expect("remove fixture file");
    std::os::unix::fs::symlink(&outside, path).expect("create fixture symlink");
    assert!(
        !call(
            &home,
            "assistant_voice_document_delete",
            json!({"group_id":group_id,"document_path":"voice/link.md"})
        )
        .ok
    );
    assert_eq!(
        std::fs::read_to_string(outside).expect("read document text"),
        "outside"
    );
}
