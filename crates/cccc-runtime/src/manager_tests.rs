use super::{
    start, status, stop, stop_all, stop_if_started_at, submit_interruptible, write,
    write_to_session_within,
};
use crate::registry::lookup;
use crate::test_support::{spec, test_guard};
use crate::{RuntimeError, history};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

#[test]
#[cfg(target_os = "linux")]
fn stop_can_finish_while_terminal_input_is_backpressured() {
    let _guard = test_guard();
    let temp = tempfile::tempdir().expect("tempdir");
    let group = "g_blocked_terminal_input";
    let actor = "peer1";
    start(spec(
        &temp,
        group,
        actor,
        "stty raw -echo; touch ready; i=0; while [ ! -f release ] && [ $i -lt 500 ]; do sleep 0.02; i=$((i + 1)); done; dd bs=65536 count=16 iflag=fullblock of=/dev/null 2>/dev/null",
    ))
    .expect("non-reading terminal");
    let deadline = std::time::Instant::now() + Duration::from_secs(2);
    while !temp.path().join("ready").exists() && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(5));
    }
    let ready = temp.path().join("ready").exists();
    let (entered_tx, entered_rx) = std::sync::mpsc::channel();
    let writer = std::thread::spawn(move || {
        entered_tx.send(()).expect("entered");
        write(group, actor, &vec![b'x'; 1024 * 1024])
    });
    entered_rx.recv().expect("writer started");
    // Allow the PTY input queue to fill. The fixture never consumes those bytes.
    std::thread::sleep(Duration::from_millis(100));
    let backpressured = !writer.is_finished();
    let (stopped_tx, stopped_rx) = std::sync::mpsc::channel();
    let stopper = std::thread::spawn(move || {
        let result = stop(group, actor);
        stopped_tx.send(result).expect("stopped receiver");
    });
    let stopped_without_release = stopped_rx.recv_timeout(Duration::from_secs(1));
    // Always release our fixture before assertions, including on the old code,
    // so reproducing the bug does not leave a blocked worker or child behind.
    std::fs::write(temp.path().join("release"), b"").expect("release fixture");
    stopper.join().expect("stopper");
    let _ = writer.join().expect("writer");
    assert!(
        ready && backpressured,
        "fixture must reach blocked input before stop"
    );
    stopped_without_release
        .expect("stop must not wait for the Actor to consume a blocked terminal write")
        .expect("stop");
}

fn wait_for_file(path: &std::path::Path) -> bool {
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while !path.exists() && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(5));
    }
    path.exists()
}

/// A bounded write gives up on a held input gate, on a terminal that stopped
/// reading and on a replaced terminal, and its abandoned write cannot hold up
/// the stop that follows.
#[test]
fn bounded_write_gives_up_without_holding_up_stop() {
    let _guard = test_guard();
    let temp = tempfile::tempdir().expect("tempdir");
    let group = "g_bounded_terminal_input";
    let actor = "viewer";
    let viewer = start(spec(
        &temp,
        group,
        actor,
        "stty raw -echo; touch ready; i=0; while [ ! -f release ] && [ $i -lt 500 ]; do sleep 0.02; i=$((i + 1)); done",
    ))
    .expect("non-reading terminal");
    assert!(wait_for_file(&temp.path().join("ready")), "terminal ready");
    let bound = Duration::from_millis(200);

    let session = lookup(group, actor).expect("registered terminal");
    let gate = session.lock().expect("session").input_gate();
    let held = gate.lock().expect("input gate");
    let started = std::time::Instant::now();
    assert!(!write_to_session_within(&viewer, b"\x03", bound).expect("held gate"));
    assert!(
        started.elapsed() < Duration::from_secs(1),
        "held gate is bounded"
    );
    drop(held);

    let started = std::time::Instant::now();
    let filled = write_to_session_within(&viewer, &vec![b'x'; 1024 * 1024], bound);
    assert!(!filled.expect("full input queue"));
    assert!(
        started.elapsed() < Duration::from_secs(1),
        "full queue is bounded"
    );

    let mut replaced = viewer.clone();
    replaced.started_at = "another start".into();
    assert!(!write_to_session_within(&replaced, b"x", bound).expect("replaced terminal"));

    let (stopped_tx, stopped_rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = stopped_tx.send(stop(group, actor));
    });
    let stopped = stopped_rx.recv_timeout(Duration::from_secs(2));
    std::fs::write(temp.path().join("release"), b"").expect("release fixture");
    stopped
        .expect("stop does not wait on the abandoned write")
        .expect("stop");
    assert!(!write_to_session_within(&viewer, b"x", bound).expect("stopped terminal"));
}

#[test]
#[cfg(target_os = "linux")]
fn cancellation_releases_backpressured_input_and_waiting_submission() {
    let _guard = test_guard();
    let temp = tempfile::tempdir().expect("tempdir");
    let group = "g_cancel_blocked_input";
    let actor = "peer1";
    start(spec(
        &temp, group, actor,
        "stty raw -echo; touch ready; i=0; while [ ! -f release ] && [ $i -lt 500 ]; do sleep 0.02; i=$((i + 1)); done; dd bs=65536 count=16 iflag=fullblock of=/dev/null 2>/dev/null",
    )).expect("non-reading terminal");
    let deadline = std::time::Instant::now() + Duration::from_secs(2);
    while !temp.path().join("ready").exists() && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(5));
    }
    let ready = temp.path().join("ready").exists();
    let blocked_cancel = Arc::new(AtomicBool::new(false));
    let cancel = Arc::clone(&blocked_cancel);
    let (blocked_tx, blocked_rx) = std::sync::mpsc::channel();
    let blocked = std::thread::spawn(move || {
        let result = submit_interruptible(
            group,
            actor,
            &vec![b'x'; 1024 * 1024],
            b"",
            Duration::ZERO,
            &cancel,
        );
        blocked_tx.send(result).expect("blocked receiver");
    });
    std::thread::sleep(Duration::from_millis(100));
    let backpressured = !blocked.is_finished();
    let waiting_cancel = Arc::new(AtomicBool::new(false));
    let cancel = Arc::clone(&waiting_cancel);
    let (waiting_tx, waiting_rx) = std::sync::mpsc::channel();
    let waiting = std::thread::spawn(move || {
        let result = submit_interruptible(
            group,
            actor,
            b"must-not-be-written",
            b"",
            Duration::ZERO,
            &cancel,
        );
        waiting_tx.send(result).expect("waiting receiver");
    });
    std::thread::sleep(Duration::from_millis(100));
    let gate_blocked = !waiting.is_finished();
    waiting_cancel.store(true, Ordering::Release);
    let waiting_result = waiting_rx.recv_timeout(Duration::from_secs(1));
    let first_still_blocked = !blocked.is_finished();
    blocked_cancel.store(true, Ordering::Release);
    let blocked_result = blocked_rx.recv_timeout(Duration::from_secs(1));
    // Release before asserting so the reproducer also cleans up on regression.
    std::fs::write(temp.path().join("release"), b"").expect("release");
    stop(group, actor).expect("cleanup");
    blocked.join().expect("blocked submission");
    waiting.join().expect("waiting submission");
    assert!(ready && backpressured && gate_blocked && first_still_blocked);
    assert!(
        !waiting_result
            .expect("gate wait must be cancellable")
            .expect("waiting result")
    );
    assert!(
        !blocked_result
            .expect("blocked PTY write must be cancellable")
            .expect("blocked result")
    );
}

#[test]
#[cfg(target_os = "linux")]
fn revoked_attachment_releases_backpressured_input() {
    let _guard = test_guard();
    for takeover in [false, true] {
        let temp = tempfile::tempdir().expect("tempdir");
        let group = "g_revoked_blocked_input";
        let actor = "peer1";
        start(spec(
            &temp,
            group,
            actor,
            "stty raw -echo; touch ready; sleep 30",
        ))
        .expect("terminal");
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while !temp.path().join("ready").exists() && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        let attachment = crate::attach(
            group,
            actor,
            crate::TerminalAttachMode::Control,
            false,
            None,
        )
        .expect("attachment");
        let input = attachment.input();
        let (tx, rx) = std::sync::mpsc::channel();
        let writer = std::thread::spawn(move || {
            tx.send(input.write(&vec![b'x'; 1024 * 1024]))
                .expect("receiver");
        });
        std::thread::sleep(Duration::from_millis(100));
        let blocked = !writer.is_finished();
        let replacement = if takeover {
            Some(
                crate::attach(group, actor, crate::TerminalAttachMode::Control, true, None)
                    .expect("takeover"),
            )
        } else {
            drop(attachment);
            None
        };
        let result = rx.recv_timeout(Duration::from_secs(1));
        stop(group, actor).expect("cleanup");
        writer.join().expect("writer");
        drop(replacement);
        assert!(blocked, "fixture must block before revocation");
        assert!(
            !result
                .expect("revocation must release blocked input")
                .expect("write result")
        );
    }
}

#[test]
fn unready_terminal_timeout_and_cancel_do_not_write_input() {
    let _guard = test_guard();
    let temp = tempfile::tempdir().expect("tempdir");
    let group = "g_unready_input";
    let actor = "peer1";
    start(spec(&temp, group, actor, "sleep 5")).expect("terminal");
    assert!(
        !super::wait_for_input_ready(
            group,
            actor,
            Duration::from_millis(50),
            &AtomicBool::new(false)
        )
        .expect("timeout")
    );
    assert!(
        !super::wait_for_input_ready(group, actor, Duration::from_secs(5), &AtomicBool::new(true))
            .expect("cancel")
    );
    assert!(
        !history(group, actor, None, 1024)
            .expect("history")
            .data
            .contains("bootstrap")
    );
    stop(group, actor).expect("stop");
}

#[test]
fn captures_process_output() {
    let _guard = test_guard();
    let temp = tempfile::tempdir().expect("tempdir");
    start(spec(
        &temp,
        "g_test",
        "peer1",
        "printf runtime-ready; sleep 1",
    ))
    .expect("start");
    std::thread::sleep(Duration::from_millis(100));
    assert!(
        history("g_test", "peer1", None, 1024)
            .expect("history")
            .data
            .contains("runtime-ready")
    );
    assert!(status("g_test", "peer1").expect("status").running);
    stop("g_test", "peer1").expect("stop");
}

#[test]
fn stop_all_terminates_every_runtime() {
    let _guard = test_guard();
    let temp = tempfile::tempdir().expect("tempdir");
    for actor in ["peer1", "peer2"] {
        start(spec(&temp, "g_stop_all", actor, "sleep 30")).expect("start");
    }
    assert_eq!(stop_all().expect("stop all").len(), 2);
    assert!(status("g_stop_all", "peer1").is_err());
    assert!(status("g_stop_all", "peer2").is_err());
}

#[test]
fn a_stopping_terminal_remains_registered_until_its_process_is_reaped() {
    let _guard = test_guard();
    let temp = tempfile::tempdir().expect("tempdir");
    let group = "g_stopping_terminal";
    let actor = "peer";
    let started = start(spec(&temp, group, actor, "sleep 30")).expect("start");
    let current = lookup(group, actor).expect("registered terminal");
    let session = current
        .lock()
        .expect("hold terminal before it can be stopped");
    let stopping = std::thread::spawn(move || stop(group, actor));
    let deadline = std::time::Instant::now() + Duration::from_secs(3);
    // The stop thread either takes a reference alongside the registry, or
    // removes the entry prematurely. Holding the mutex keeps the child alive.
    let still_registered = loop {
        if lookup(group, actor).is_err() {
            break false;
        }
        if Arc::strong_count(&current) >= 3 {
            break true;
        }
        if std::time::Instant::now() >= deadline {
            break false;
        }
        std::thread::sleep(Duration::from_millis(5));
    };
    drop(session);
    let stopped = stopping.join().expect("stop worker").expect("stop");
    assert!(
        still_registered,
        "the live terminal disappeared during stop"
    );
    assert_eq!(started.started_at, stopped.started_at);
    assert!(!stopped.running);
    assert!(matches!(
        lookup(group, actor),
        Err(RuntimeError::NotFound(..))
    ));
}

#[test]
fn conditional_stop_preserves_a_different_session() {
    let _guard = test_guard();
    let temp = tempfile::tempdir().expect("tempdir");
    start(spec(&temp, "g_conditional_stop", "peer1", "sleep 30")).expect("start");
    assert!(
        stop_if_started_at("g_conditional_stop", "peer1", "stale")
            .expect("conditional stop")
            .is_none()
    );
    assert!(
        status("g_conditional_stop", "peer1")
            .expect("status")
            .running
    );
    stop("g_conditional_stop", "peer1").expect("cleanup");
}

#[test]
fn restarts_a_naturally_exited_session_without_reap() {
    let _guard = test_guard();
    let temp = tempfile::tempdir().expect("tempdir");
    start(spec(&temp, "g_restart_exited", "peer1", "exit 0")).expect("first");
    for _ in 0..100 {
        if !status("g_restart_exited", "peer1").expect("status").running {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    assert!(!status("g_restart_exited", "peer1").expect("status").running);
    start(spec(&temp, "g_restart_exited", "peer1", "sleep 30")).expect("restart");
    stop("g_restart_exited", "peer1").expect("cleanup");
}

#[test]
fn write_rejects_a_naturally_exited_session_before_reap() {
    let _guard = test_guard();
    let temp = tempfile::tempdir().expect("tempdir");
    let group_id = "g_write_exited";
    let actor_id = "peer1";
    start(spec(&temp, group_id, actor_id, "exit 0")).expect("start");
    for _ in 0..100 {
        if !status(group_id, actor_id).expect("status").running {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }

    assert!(matches!(
        write(group_id, actor_id, b"must-not-be-reported-as-delivered"),
        Err(RuntimeError::NotFound(group, actor))
            if group == group_id && actor == actor_id
    ));
    stop(group_id, actor_id).expect("cleanup");
}

#[test]
fn submit_delay_stops_promptly_when_cancelled() {
    let _guard = test_guard();
    let temp = tempfile::tempdir().expect("tempdir");
    start(spec(&temp, "g_cancel_submit", "peer1", "sleep 30")).expect("start");
    let cancelled = Arc::new(AtomicBool::new(false));
    let worker_cancelled = Arc::clone(&cancelled);
    let started = std::time::Instant::now();
    let worker = std::thread::spawn(move || {
        submit_interruptible(
            "g_cancel_submit",
            "peer1",
            b"echo delayed",
            b"\r",
            Duration::from_secs(5),
            &worker_cancelled,
        )
        .expect("submit")
    });
    std::thread::sleep(Duration::from_millis(50));
    cancelled.store(true, Ordering::Release);
    assert!(!worker.join().expect("join"));
    assert!(started.elapsed() < Duration::from_millis(500));
    stop("g_cancel_submit", "peer1").expect("cleanup");
}
