use super::{HistoryConfig, TranscriptArchive};
use crate::{read_latest_page, read_latest_since};

fn config(root: &std::path::Path, name: &str, max_bytes: usize) -> HistoryConfig {
    HistoryConfig {
        path: root.join(format!("{name}.pty")),
        max_bytes,
        hot_bytes: 8,
        persist: true,
    }
}

#[test]
fn persists_cursor_pages_and_compacts_to_the_bounded_tail() {
    let temp = tempfile::tempdir().expect("tempdir");
    let mut archive =
        TranscriptArchive::create(config(temp.path(), "session", 10)).expect("archive");
    archive
        .append(b"abcdefghijklmnopqrstuvwxyz")
        .expect("append");
    archive.flush().expect("flush");

    let page = read_latest_page(temp.path(), None, 100).expect("latest page");
    assert_eq!(page.data, "qrstuvwxyz");
    assert_eq!(page.start_cursor, 16);
    assert_eq!(page.end_cursor, 26);
    assert!(!page.cursor_expired);

    let expired = read_latest_since(temp.path(), 3, 100).expect("expired page");
    assert_eq!(expired.data, "qrstuvwxyz");
    assert_eq!(expired.start_cursor, 16);
    assert!(expired.cursor_expired);
}
