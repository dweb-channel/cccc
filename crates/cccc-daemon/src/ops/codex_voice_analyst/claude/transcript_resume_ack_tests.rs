use super::{tests::harness, *};

fn resume_ack() -> Value {
    json!({
        "type":"assistant", "sessionId":"session-1", "isApiErrorMessage":false,
        "parentUuid":"resume-meta", "uuid":"resume-ack",
        "message":{"model":"<synthetic>","content":[{"type":"text","text":"No response requested."}]}
    })
}

#[test]
fn resume_ack_exception_preserves_session_and_orphan_output_guards() {
    for field in [
        "real_model",
        "api_error",
        "error_field",
        "other_text",
        "extra_block",
        "foreign_session",
    ] {
        let (mut state, _) = harness();
        let mut record = resume_ack();
        match field {
            "real_model" => record["message"]["model"] = json!("claude"),
            "api_error" => record["isApiErrorMessage"] = json!(true),
            "error_field" => record["error"] = json!("provider_error"),
            "other_text" => record["message"]["content"][0]["text"] = json!("unexpected output"),
            "extra_block" => record["message"]["content"]
                .as_array_mut()
                .expect("complete as array mut in fixture")
                .push(json!({"type":"tool_use","id":"tool-1"})),
            "foreign_session" => record["sessionId"] = json!("another-session"),
            _ => unreachable!(),
        }
        assert!(
            state.ingest(&record, None).is_err(),
            "{field} must still fail closed"
        );
    }
}
