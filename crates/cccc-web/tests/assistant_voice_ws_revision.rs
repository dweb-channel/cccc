#[path = "assistant_voice_ws_revision/support.rs"]
mod support;

use ::tokio_tungstenite::tungstenite::Message;
use cccc_core::{GroupStore, ledger};
use futures_util::SinkExt;
use support::*;

#[tokio::test]
async fn final_persistence_failure_is_reported_to_the_websocket_caller() {
    let mut harness = setup().await;
    let lease_id = acquire_document_lease(&harness).await;
    let mut socket = start_document_recording(&harness, &lease_id, "session-failure").await;
    socket
        .send(Message::Binary(vec![0_u8; 1_600].into()))
        .await
        .expect("send audio");
    shutdown(&harness.home).await;
    (&mut harness.daemon)
        .await
        .expect("daemon task")
        .expect("daemon shutdown");

    send_stop(&mut socket).await;
    let frames = collect_frames(&mut socket).await;
    let final_event = frames
        .iter()
        .find(|frame| frame["type"] == "final_asr_text")
        .expect("final ASR event");
    assert_eq!(final_event["ok"], true);
    assert_eq!(final_event["transcript_persisted"], false);
    assert_eq!(final_event["transcript_persistence"], "failed");
    assert_eq!(
        final_event["transcript_persistence_error"]["code"],
        "daemon_unavailable"
    );
    harness.web.kill().await.expect("stop web child");
    let _ = harness.web.wait().await;
}

cccc_daemon::session_owner_test_entry!();
