use super::TerminalStateMirror;
use retach::screen::Screen;

fn visible_text(screen: &Screen) -> String {
    screen
        .visible_rows()
        .map(|row| row.iter().map(|cell| cell.c).collect::<String>())
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn snapshot_restores_the_exact_cursor_screen_and_native_scrollback() {
    let mut mirror = TerminalStateMirror::new(12, 3);
    mirror.process(b"old line\r\nsecond\r\n\x1b[2J\x1b[Hlatest");

    let snapshot = mirror.snapshot(42).expect("snapshot");
    let mut restored = Screen::new(snapshot.cols, snapshot.rows, 512);
    restored.process(&snapshot.data);

    assert_eq!(snapshot.cursor, 42);
    assert_eq!((snapshot.cols, snapshot.rows), (12, 3));
    assert!(visible_text(&restored).contains("latest"));
    assert!(!visible_text(&restored).contains("old line"));

    mirror.process(b"\r\nline one\r\nline two\r\nline three\r\nline four\r\nlatest");

    let snapshot = mirror.snapshot(55).expect("snapshot");
    let mut restored = Screen::new(snapshot.cols, snapshot.rows, 512);
    restored.process(&snapshot.data);
    let history = restored
        .get_history()
        .into_iter()
        .map(|line| String::from_utf8_lossy(&line).into_owned())
        .collect::<Vec<_>>()
        .join("\n");

    assert!(history.contains("line one"));
    assert!(history.contains("line two"));
    assert!(visible_text(&restored).contains("latest"));
}

#[test]
fn cursor_queries_track_the_screen_across_fragments_and_unsafe_snapshots() {
    let mut mirror = TerminalStateMirror::new(80, 24);
    assert!(mirror.process(b"\x1b[6").is_empty());
    assert_eq!(mirror.process(b"n"), [b"\x1b[1;1R".to_vec()]);
    assert!(mirror.process(b"plain output").is_empty());
    assert_eq!(
        mirror.process(b"\x1b[5;10H\x1b[6n\x1b[?6n"),
        [b"\x1b[5;10R".to_vec(), b"\x1b[?5;10R".to_vec()]
    );

    // Unsupported graphics prevent a safe snapshot; they do not turn off replies.
    assert_eq!(
        mirror.process(b"\x1bPqgraphics\x1b\\\x1b[9;3H\x1b[6n"),
        [b"\x1b[9;3R".to_vec()]
    );
    assert!(mirror.snapshot(12).is_none());
}

#[test]
fn mixed_terminal_queries_preserve_response_order() {
    let mut mirror = TerminalStateMirror::new(80, 24);
    assert_eq!(
        mirror.process(b"\x1b[6n\x1b]10;?;?\x1b\\\x1b]11;?\x1b\\\x1b[5n"),
        [
            b"\x1b[1;1R".to_vec(),
            b"\x1b]10;rgb:e2e2/e8e8/f0f0\x1b\\".to_vec(),
            b"\x1b]11;rgb:0f0f/1717/2a2a\x1b\\".to_vec(),
            b"\x1b]11;rgb:0f0f/1717/2a2a\x1b\\".to_vec(),
            b"\x1b[0n".to_vec(),
        ]
    );
}

#[test]
fn snapshots_resume_partial_control_sequences_and_unicode_against_the_live_screen() {
    let mut mirror = TerminalStateMirror::new(20, 2);
    let mut expected = Screen::new(20, 2, 512);
    let prefix = b"base\x1b[31";
    let suffix = b"mRED\x1b[0m";
    mirror.process(prefix);
    let snapshot = mirror
        .snapshot(prefix.len() as u64)
        .expect("partial CSI snapshot");
    let mut restored = Screen::new(snapshot.cols, snapshot.rows, 512);
    restored.process(&snapshot.data);
    restored.process(suffix);
    expected.process(prefix);
    expected.process(suffix);
    assert_eq!(visible_text(&restored), visible_text(&expected));

    mirror.process(suffix);
    mirror.process(b"\r\n");
    let glyph = "你".as_bytes();
    mirror.process(&glyph[..2]);
    let offset = (prefix.len() + suffix.len() + 2 + 2) as u64;
    let snapshot = mirror.snapshot(offset).expect("partial UTF-8 snapshot");
    let mut restored = Screen::new(snapshot.cols, snapshot.rows, 512);
    restored.process(&snapshot.data);
    restored.process(&glyph[2..]);
    expected.process(b"\r\n");
    expected.process(glyph);
    assert_eq!(visible_text(&restored), visible_text(&expected));
    assert!(visible_text(&restored).contains('你'));
}

#[test]
fn resizing_preserves_metadata_and_oversized_terminals_keep_the_query_fallback() {
    let mut mirror = TerminalStateMirror::new(80, 24);
    mirror.resize(132, 40);
    let resized = mirror.snapshot(0).expect("resized snapshot");
    assert_eq!((resized.cols, resized.rows), (132, 40));
    mirror.resize(u16::MAX, u16::MAX);
    assert_eq!(mirror.size(), (u16::MAX, u16::MAX));
    assert!(mirror.snapshot(0).is_none());

    let mut oversized = TerminalStateMirror::new(u16::MAX, u16::MAX);
    assert!(oversized.snapshot(0).is_none());
    assert_eq!(
        oversized.process(b"\x1b[6n\x1b[?6n\x1b]10;?\x1b\\"),
        [
            b"\x1b[1;1R".to_vec(),
            b"\x1b[?1;1R".to_vec(),
            b"\x1b]10;rgb:e2e2/e8e8/f0f0\x1b\\".to_vec(),
        ]
    );
}
