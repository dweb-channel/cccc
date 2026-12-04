use super::*;

#[test]
fn disabled_recording_checkpoints_still_process_the_final_document_transcript() {
    let (_temp, home, _, group_id) = enabled_voice_group();
    ok(
        &home,
        "voice_secretary_settings_update",
        json!({"settings":{"config":{"auto_document_max_window_seconds":null}}}),
    );
    let appended = ok(
        &home,
        "assistant_voice_transcript_append",
        json!({
            "group_id":group_id,"session_id":"checkpoints-off","segment_id":"final-asr",
            "document_path":"notes.md","text":"Keep this final recording","is_final":true,"flush":true,
            "transcript_stage":"final","revision_only":true
        }),
    );
    assert_eq!(appended.result["input_event_created"], true);
    assert!(
        appended.result["input_event"]["text"]
            .as_str()
            .is_some_and(|text| text.contains("Keep this final recording"))
    );
    assert_eq!(
        appended.result["assistant"]["config"]["auto_document_max_window_seconds"],
        Value::Null
    );
}
