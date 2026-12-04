use super::*;
use std::sync::mpsc;
use std::time::Duration;

fn fixture() -> (tempfile::TempDir, HomeLayout, Arc<Recovery>) {
    let temp = tempfile::tempdir().expect("temporary home");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    let key = (format!("trust-{}", uuid::Uuid::new_v4()), "actor".into());
    let recovery = Arc::new(Recovery::register(key).expect("register prompt"));
    (temp, home, recovery)
}

// Provider launch/attachment/cleanup are the external boundary. The launch guards,
// cancellation registry and supervisor stop paths below are the production ones.
#[test]
fn waiting_for_runtime_permission_does_not_reserve_the_actor_start_guard() {
    let (_temp, home, recovery) = fixture();
    // Normal Actor startup already owns this permit before taking StartGuard.
    let permit = crate::runtime_start_gate::permit(&home).expect("normal start permit");
    let worker_home = home.clone();
    let worker_recovery = Arc::clone(&recovery);
    let (ready_tx, ready_rx) = mpsc::channel();
    let retry = std::thread::spawn(move || {
        ready_tx.send(()).expect("retry scheduled");
        recover(
            &worker_home,
            &worker_recovery,
            || true,
            || Ok(()),
            |_| Ok(()),
            |_| Ok(()),
        )
    });
    ready_rx
        .recv_timeout(Duration::from_secs(3))
        .expect("retry running");
    // Give the competing retry a chance to block on the held global permit.
    std::thread::sleep(Duration::from_millis(100));
    let key = recovery.key.clone();
    let (acquired_tx, acquired_rx) = mpsc::channel();
    let normal = std::thread::spawn(move || {
        let _start = StartGuard::acquire(&key).expect("normal Actor start guard");
        acquired_tx
            .send(())
            .expect("normal Actor start can proceed");
    });
    let progressed = acquired_rx.recv_timeout(Duration::from_secs(3)).is_ok();
    // Release even when the old lock ordering blocked progress, so failures cannot
    // poison the shared runtime gate or hang the rest of the test process.
    drop(permit);
    normal.join().expect("normal start thread");
    retry.join().expect("retry thread").expect("retry result");
    assert!(
        progressed,
        "trust retry must not hold StartGuard while waiting for a permit"
    );
}

#[test]
fn only_a_real_workspace_refusal_keeps_trust_recovery_waiting() {
    let (_temp, home, recovery) = fixture();
    let refusal = crate::ops::codex_voice_analyst::claude_workspace_refusal(
        "Workspace not trusted",
        std::path::Path::new("/fixture/workspace"),
    )
    .expect("typed trust refusal");
    assert!(
        !recover::<()>(
            &home,
            &recovery,
            || true,
            || Err(refusal),
            |_| panic!("a refused launch must not attach"),
            |_| panic!("no session was created"),
        )
        .expect("wait for operator approval")
    );
    for kind in [
        std::io::ErrorKind::InvalidData,
        std::io::ErrorKind::TimedOut,
    ] {
        let result = recover::<()>(
            &home,
            &recovery,
            || true,
            || Err(std::io::Error::new(kind, "unrelated launch failure")),
            |_| panic!("a failed launch must not attach"),
            |_| panic!("no session was created"),
        );
        assert_eq!(
            result
                .expect_err("configuration writes must not repeat this launch")
                .kind(),
            kind
        );
    }
}
