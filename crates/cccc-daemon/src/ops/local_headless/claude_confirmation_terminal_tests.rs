use super::{Fixture, isolated, start_prompt, waiting};
use crate::ops::local_headless as headless;

#[test]
fn explicit_start_replaces_an_orphaned_confirmation() {
    if isolated("confirmation::terminal::explicit_start_replaces_an_orphaned_confirmation") {
        return;
    }
    let f = Fixture::new("disclaimer");
    start_prompt(&f);
    let original = cccc_runtime::status(&f.group.group_id, &f.actor.id)
        .expect("original confirmation terminal");
    headless::retry_confirmation(&f.group.group_id, &f.actor.id).expect("cancel watcher");
    assert!(
        !headless::confirmation_pending_active(&f.group.group_id, &f.actor.id)
            .expect("check cancelled watcher")
    );
    assert!(
        headless::confirmation_terminal::owns(&f.group.group_id, &f.actor.id)
            .expect("check orphaned prompt")
    );
    let event = f.delivery().event;
    assert_eq!(
        crate::ops::actor_delivery::dispatch(&f.home, &f.group, &event).queued,
        1
    );
    f.wait(|| f.delivery_state(&event.id).as_deref() == Some("claimed"));
    std::fs::remove_file(f.config.join("prompt_stage")).expect("clear old prompt marker");
    let started = f.lifecycle("actor_start");
    assert!(started.ok, "{:?}", started.error);
    assert!(
        waiting(&f),
        "explicit Start must restore a confirmation watcher"
    );
    let replacement = cccc_runtime::status(&f.group.group_id, &f.actor.id)
        .expect("replacement confirmation terminal");
    assert_ne!(
        (replacement.pid, replacement.started_at),
        (original.pid, original.started_at)
    );
    f.wait(|| f.config.join("prompt_stage").exists());
    super::input(&f, b"yes\r");
    f.wait(|| f.delivery_state(&event.id).as_deref() == Some("accepted"));
    f.wait(|| {
        std::fs::read_to_string(f.config.join("received"))
            .is_ok_and(|text| text.contains("PENDING_TASK"))
    });
    let received = std::fs::read_to_string(f.config.join("received")).expect("read delivery");
    assert_eq!(received.matches("PENDING_TASK").count(), 1);
}
