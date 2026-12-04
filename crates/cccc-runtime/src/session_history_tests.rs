use crate::session_history::SessionHistory;
use crate::transcript_archive::HistoryConfig;

fn config(root: &std::path::Path) -> HistoryConfig {
    HistoryConfig {
        path: root.join("session.pty"),
        max_bytes: 1024,
        hot_bytes: 1024,
        persist: true,
    }
}

#[test]
fn clear_keeps_archive_and_hot_buffer_aligned() {
    let temp = tempfile::tempdir().expect("tempdir");
    let history = SessionHistory::new(Some(config(temp.path()))).expect("history");
    history.push(b"old").expect("old");
    history.clear().expect("clear");
    history.push(b"new").expect("new");

    assert_eq!(history.page(None, 1024).expect("archive").data, "new");
    assert_eq!(history.retained_page().expect("hot").data, "new");
}

#[cfg(unix)]
#[test]
fn archive_failure_falls_back_to_the_hot_buffer() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().join("history");
    let history = SessionHistory::new(Some(config(&root))).expect("history");
    std::fs::remove_dir_all(&root).expect("remove archive directory");

    assert!(history.push(b"first").is_err());
    history.push(b" second").expect("hot-buffer fallback");

    assert_eq!(
        history.page(None, 1024).expect("fallback page").data,
        "first second"
    );
}

#[test]
fn persistence_can_be_disabled_without_losing_hot_history() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().join("memory-only");
    let mut history_config = config(&root);
    history_config.persist = false;
    let history = SessionHistory::new(Some(history_config)).expect("history");

    history.push(b"memory only").expect("push");

    assert_eq!(
        history.page(None, 1024).expect("history page").data,
        "memory only"
    );
    assert!(!root.exists());
}
