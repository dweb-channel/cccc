use super::super::*;
use super::fake_server::{fake_analyst_server, fake_disconnecting_analyst_server};
use crate::ops::codex_voice_analyst::{AnalystSession, WorkspaceBinding};
use cccc_core::{HomeLayout, voice_recording_lease};
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

#[tokio::test]
async fn grok_request_ids_are_fenced_by_call_while_projected_context_retains_raw_ids() {
    use cccc_contracts::codex_voice::VoiceProvider;
    use std::sync::atomic::Ordering;
    let temp = tempfile::tempdir().expect("Grok fixture");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("home");
    let (endpoint, server, starts, steers) = fake_analyst_server().await;
    let session = AnalystSession::connect_for_test(
        WorkspaceBinding {
            root: temp.path().into(),
        },
        "shared-analyst".into(),
        endpoint,
        "codex".into(),
    )
    .await
    .expect("Analyst fixture");
    let analyst = Arc::new(CodexVoiceAnalyst::from_session(session));
    let event = json!({"type":"response.function_call_arguments.done", "name":"cccc_investigate", "call_id":"same-raw-call", "arguments":"{\"request\":\"Inspect the current request\"}"});
    let mut identities = Vec::new();
    for _ in 0..2 {
        let call = CodexVoiceCall::start_with_provider(
            &home,
            Some(Arc::clone(&analyst)),
            None,
            VoiceProvider::Grok,
        )
        .await
        .expect("Grok call");
        let VoiceDelegationAdmission::Turn(receipt) = call
            .route_provider_event(call.generation(), &event, &Default::default())
            .await
            .expect("admitted")
            .expect("tool")
        else {
            panic!("controlled fixture turn");
        };
        identities.push(receipt.delegation_id.clone());
        assert!(
            receipt
                .delegation_id
                .starts_with(&format!("grok:{}:", call.generation()))
        );
        assert!(
            call.route_provider_event("stale-call", &event, &Default::default())
                .await
                .is_err()
        );
        call.route_provider_event(call.generation(), &event, &Default::default())
            .await
            .expect("duplicate is idempotent");
        let commands = call
            .take_final_projection(
                call.generation(),
                &receipt.delegation_id,
                &receipt.turn_id,
                "Scoped final result",
            )
            .await
            .expect("project")
            .expect("result")
            .commands;
        let text = commands
            .iter()
            .filter_map(|command| command["content"][0]["text"].as_str())
            .collect::<String>();
        assert!(text.contains("\"cccc_investigation_calls\":[\"same-raw-call\"]"));
        assert!(text.contains("\"completed\":true"));
        assert!(text.contains("Scoped final result"));
        call.stop(call.generation()).await.expect("stop audio");
    }
    assert_ne!(identities[0], identities[1]);
    assert_eq!(starts.load(Ordering::SeqCst), 1);
    assert_eq!(steers.load(Ordering::SeqCst), 1);
    analyst.shutdown().await.expect("cleanup");
    server.await.expect("fixture");
}

#[tokio::test]
async fn analyst_disconnect_is_generation_bound_and_call_drop_releases_the_lease() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    let root = temp.path().join("root");
    std::fs::create_dir_all(&root).expect("root");
    let (endpoint, server) = fake_disconnecting_analyst_server().await;
    let analyst = AnalystSession::connect_for_test(
        WorkspaceBinding { root },
        "analyst-disconnect".into(),
        endpoint,
        PathBuf::from("codex"),
    )
    .await
    .expect("Analyst");
    let lease =
        CallLease::acquire(&home, "g_voice", "Voice", "codex-voice:call-d").expect("call lease");
    let call = CodexVoiceCall {
        provider: cccc_contracts::codex_voice::VoiceProvider::Codex,
        application_context: None,
        generation: "call-d".into(),
        analyst: Some(Arc::new(CodexVoiceAnalyst::from_session(analyst))),
        lease,
        state: tokio::sync::Mutex::new(CallState::default()),
    };
    let mut events = call.subscribe_analyst();
    assert!(
        call.begin_delegation(
            "call-d",
            &ProviderDelegation {
                id: "provider-ambiguous".into(),
                text: "disconnect while starting".into(),
            },
        )
        .await
        .is_err()
    );
    let disconnected = tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            let event = events.recv().await.expect("Analyst event");
            if event.message["method"]
                == super::super::super::codex_voice_analyst::MANAGED_AGENT_DISCONNECTED_METHOD
            {
                return event;
            }
        }
    })
    .await
    .expect("disconnect event");
    assert_eq!(disconnected.generation, "analyst-disconnect");
    drop(call);
    assert_eq!(
        voice_recording_lease::current(&home).expect("recording lease state"),
        json!({})
    );
    server.await.expect("disconnecting Analyst server");
}
