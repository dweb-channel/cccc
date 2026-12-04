use super::{AttachmentRegistry, TerminalAttachMode, TerminalAttachOptions, TerminalAttachment};
use crate::session_history::SessionHistory;
use crate::terminal_initial_output::TerminalInitialOutputKind;

fn attachment(
    history: &SessionHistory,
    registry: &AttachmentRegistry,
    mode: TerminalAttachMode,
    takeover: bool,
) -> TerminalAttachment {
    TerminalAttachment::new(
        "g_attach".into(),
        "peer".into(),
        TerminalAttachOptions {
            mode,
            takeover,
            since: None,
            prefer_snapshot: false,
        },
        registry.clone(),
        history.clone(),
    )
    .expect("attachment")
}

#[tokio::test]
async fn negotiated_snapshot_uses_the_raw_cursor_as_its_live_fence() {
    let history = SessionHistory::new(None).expect("history");
    let raw = b"old\r\n\x1b[2J\x1b[Hlatest";
    history.push(raw).expect("screen output");
    let registry = AttachmentRegistry::default();
    let mut client = TerminalAttachment::new(
        "g_attach".into(),
        "peer".into(),
        TerminalAttachOptions {
            mode: TerminalAttachMode::Viewer,
            takeover: false,
            since: None,
            prefer_snapshot: true,
        },
        registry,
        history.clone(),
    )
    .expect("attachment");

    let snapshot = client.take_initial_output();
    assert_eq!(snapshot.kind, TerminalInitialOutputKind::Snapshot);
    assert_eq!(snapshot.start_cursor, raw.len() as u64);
    assert_eq!(snapshot.end_cursor, raw.len() as u64);
    assert!(!snapshot.data.is_empty());

    history.push(b" live").expect("live output");
    let live = client
        .next_output(64)
        .await
        .expect("next output")
        .expect("live page");
    assert_eq!(live.start_cursor, raw.len() as u64);
    assert_eq!(live.data, b" live");
}

#[test]
fn unsafe_snapshot_state_falls_back_to_the_retained_raw_replay() {
    let history = SessionHistory::new(None).expect("history");
    let raw = b"before\x1bPqgraphics\x1b\\after";
    history.push(raw).expect("output");
    let mut client = TerminalAttachment::new(
        "g_attach".into(),
        "peer".into(),
        TerminalAttachOptions {
            mode: TerminalAttachMode::Viewer,
            takeover: false,
            since: None,
            prefer_snapshot: true,
        },
        AttachmentRegistry::default(),
        history,
    )
    .expect("attachment");

    let initial = client.take_initial_output();
    assert_eq!(initial.kind, TerminalInitialOutputKind::Replay);
    assert_eq!(initial.start_cursor, 0);
    assert_eq!(initial.end_cursor, raw.len() as u64);
    assert_eq!(initial.data, raw);
}

#[tokio::test]
async fn snapshot_and_live_output_are_contiguous_and_raw() {
    let history = SessionHistory::new(None).expect("history");
    history.push(&[b'a', 0xff]).expect("snapshot output");
    let registry = AttachmentRegistry::default();
    let mut client = attachment(&history, &registry, TerminalAttachMode::Viewer, false);
    history.push(&[0xfe, b'b']).expect("live output");

    let replay = client.take_replay();
    let live = client
        .next_output(64)
        .await
        .expect("next output")
        .expect("live page");
    assert_eq!(replay.data, [b'a', 0xff]);
    assert_eq!(live.data, [0xfe, b'b']);
    assert_eq!(replay.end_cursor, live.start_cursor);
}
