use super::TerminalSequenceTracker;

#[test]
fn tracks_keyboard_modes_separately_for_main_and_alternate_screens() {
    let mut tracker = TerminalSequenceTracker::default();
    tracker.process(b"\x1b[=1u\x1b[?1049h\x1b[=8u");

    assert!(tracker.alternate_screen());
    assert_eq!(tracker.main_keyboard_restore(), b"\x1b[=1;1u");
    assert_eq!(tracker.active_keyboard_restore(), b"\x1b[=8;1u");
}
