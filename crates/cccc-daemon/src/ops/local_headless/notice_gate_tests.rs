//! Early Mail-notice admission against a managed session driven by real turn
//! events delivered through the provider reader's entry point.

use super::*;
use crate::ops::codex_voice_analyst::AnalystSession;
use serde_json::json;

// The Claude fixture resolves a control socket from its config directory;
// keep the directory for as long as the session lives.
fn session(temp: &std::path::Path) -> (Session, super::control_fixture::ControlDirectory) {
    let config = temp.canonicalize().expect("config");
    let (_listener, directory) = super::control_fixture::bind(&config);
    let session = Session {
        home: HomeLayout::from_path(config.join("home")).expect("home"),
        group_id: "g_notice".into(),
        actor_id: "peer".into(),
        workspace: Default::default(),
        managed: Arc::new(AnalystSession::claude_for_shutdown_test(
            &config,
            "abcdef09",
            Vec::new(),
            false,
        )),
        has_terminal: AtomicBool::new(true),
        viewer: Mutex::new(None),
        status: Mutex::new(HeadlessStatus {
            status: "idle".into(),
            reason: None,
            task_id: None,
            updated_at: String::new(),
            pid: None,
        }),
        stopped: AtomicBool::new(false),
        stop_lock: Mutex::new(()),
        startup_prompt: Mutex::new(None),
        active_turn: Mutex::new(None),
        journal_private: Vec::new(),
    };
    (session, directory)
}

fn event(kind: &str, data: serde_json::Value) -> Event {
    let mut event = Event::new(kind, "g_notice");
    event.data = data.as_object().cloned().expect("data");
    event
}

fn notice_due_in(seconds: i64) -> Event {
    let deliver_by = chrono::Utc::now() + chrono::Duration::seconds(seconds);
    let mut notice = event(
        "system.notify",
        json!({"kind":"mail_notice","context":{"deliver_by":deliver_by.to_rfc3339()}}),
    );
    notice.by = "system".into();
    notice
}

/// An early notice still within its hold window.
fn notice() -> Event {
    notice_due_in(3600)
}

fn turn(session: &Session, method: &str, id: &str) {
    super::super::output::handle_message(
        session,
        json!({"method":method,"params":{"turn":{"id":id}}}),
    );
}
