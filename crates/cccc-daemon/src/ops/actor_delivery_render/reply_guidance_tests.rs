use super::*;
use serde_json::json;

#[test]
fn message_and_system_headers_show_only_readable_event_timestamps() {
    let group = test_group();
    let mut event = Event::new("chat.message", "g_test");
    event.id = "event-late".into();
    event.by = "user".into();
    event.data = json!({"to":["codex-1"], "text":"line one\nline two"})
        .as_object()
        .cloned()
        .expect("object");
    event.ts = "2026-10-27T23:53:59.779834Z".into();
    let rendered = render_batch(&group, &[event.clone()]).expect("rendered");
    let header = rendered.lines().next().expect("header line");
    assert_eq!(
        header,
        "[cccc] user → codex-1 [event_id=event-late sent=2026-10-27T23:53:59Z]:"
    );

    event.ts = "not a timestamp".into();
    let rendered = render_batch(&group, &[event]).expect("rendered");
    assert!(rendered.starts_with("[cccc] user → codex-1 [event_id=event-late]:\nline one"));

    let mut event = Event::new("system.notify", "g_test");
    event.ts = "2026-10-28T01:33:18.120000Z".into();
    event.data = json!({"kind":"info","title":"notice"})
        .as_object()
        .cloned()
        .expect("object");
    let rendered = render_batch(&group, &[event]).expect("rendered");
    assert!(rendered.starts_with("[cccc] SYSTEM (info) [sent=2026-10-28T01:33:18Z]: "));

    let mut first = Event::new("chat.message", "g_test");
    first.id = "event-first".into();
    first.by = "reviewer".into();
    first.data = json!({"to":["lead"],"text":"first"})
        .as_object()
        .cloned()
        .expect("event data");
    let mut second = Event::new("chat.message", "g_test");
    second.id = "event-second".into();
    second.by = "backend".into();
    second.data = json!({"to":["lead"],"text":"second"})
        .as_object()
        .cloned()
        .expect("event data");
    first.ts = "2026-10-28T01:45:03.676332Z".into();
    second.ts = "2026-10-28T10:46:00+09:00".into();

    let rendered = render_batch(&group, &[first, second]).expect("batch");
    assert!(rendered.starts_with("[cccc] 2 new messages:"));
    assert!(rendered.contains(
        "[cccc] reviewer → lead [event_id=event-first sent=2026-10-28T01:45:03Z]: first"
    ));
    assert!(rendered.contains(
        "[cccc] backend → lead [event_id=event-second sent=2026-10-28T01:46:00Z]: second"
    ));
    assert_eq!(
        rendered
            .matches(reply_guidance::DELIVERY_REPLY_GUIDANCE)
            .count(),
        1
    );
    assert!(!rendered.contains(cccc_core::system_prompt::NEW_MESSAGE_MODE_GUIDANCE));
}
