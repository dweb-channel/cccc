use super::{App, ConfirmChoice, Effect, Screen, SetupStep};
use crate::host_state::HostIntent;
use crate::tui::setup::{InstallState, SetupCommand, SetupProgress};
use crate::tui::test_support::{checks, context, running};
use cccc_contracts::local_session::LocalSessionRuntime;
use crossterm::event::{Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers};

fn app() -> App {
    App::new(context(), running())
}

fn key(code: KeyCode, kind: KeyEventKind) -> Event {
    Event::Key(KeyEvent::new_with_kind(code, KeyModifiers::NONE, kind))
}

fn press(code: KeyCode) -> Event {
    key(code, KeyEventKind::Press)
}

fn control(letter: char, kind: KeyEventKind) -> Event {
    Event::Key(KeyEvent::new_with_kind(
        KeyCode::Char(letter),
        KeyModifiers::CONTROL,
        kind,
    ))
}

fn type_text(app: &mut App, typed: &str) {
    for ch in typed.chars() {
        assert_eq!(app.handle(press(KeyCode::Char(ch))), None);
    }
}

fn submit(app: &mut App, typed: &str) -> Option<Effect> {
    type_text(app, typed);
    app.handle(press(KeyCode::Enter))
}

#[test]
fn exit_and_capitals_mean_quit_too() {
    assert_eq!(
        submit(&mut app(), "/exit"),
        Some(Effect::Host(HostIntent::Quit))
    );
    assert_eq!(
        submit(&mut app(), " /QUIT "),
        Some(Effect::Host(HostIntent::Quit))
    );
}

#[test]
fn restart_is_suggested_only_when_the_host_can_restart() {
    let mut app = app();
    type_text(&mut app, "/res");
    assert!(app.candidates().is_empty());

    app.context.local_restart = true;
    let candidates = app.candidates();
    assert_eq!(candidates.len(), 1);
    assert_eq!(super::COMMANDS[candidates[0]].0, "/restart");
}

fn open_setup(app: &mut App) -> Option<Effect> {
    submit(app, "/setup")
}

fn checks_arrive(app: &mut App) {
    let generation = app.flow.as_ref().expect("setup flow").generation;
    app.setup = SetupProgress {
        generation,
        checking: false,
        checks: checks(),
        installs: Vec::new(),
    };
}

fn step(app: &App) -> Option<SetupStep> {
    app.flow.as_ref().map(|flow| flow.step)
}

#[test]
fn confirming_installs_the_picked_apps_in_order() {
    let mut app = app();
    open_setup(&mut app);
    checks_arrive(&mut app);
    app.handle(press(KeyCode::Down));
    app.handle(press(KeyCode::Char(' ')));
    app.handle(press(KeyCode::Up));
    app.handle(press(KeyCode::Char(' ')));
    for _ in 0..4 {
        app.handle(press(KeyCode::Down));
    }
    app.handle(press(KeyCode::Enter));
    assert_eq!(step(&app), Some(SetupStep::Confirm));
    assert_eq!(
        app.flow.as_ref().map(|flow| flow.confirm_choice),
        Some(ConfirmChoice::Cancel)
    );
    app.handle(press(KeyCode::Char('b')));
    assert_eq!(step(&app), Some(SetupStep::Select));
    app.handle(press(KeyCode::Enter));
    assert_eq!(app.handle(key(KeyCode::Enter, KeyEventKind::Repeat)), None);
    app.handle(press(KeyCode::Down));
    assert_eq!(
        app.handle(press(KeyCode::Enter)),
        Some(Effect::Setup(SetupCommand::Install {
            generation: 1,
            runtimes: vec![LocalSessionRuntime::Codex, LocalSessionRuntime::Claude],
        }))
    );
    assert_eq!(step(&app), Some(SetupStep::Finish));
    assert!(app.install_running());
}

#[test]
fn a_running_install_can_only_be_cancelled_then_left_once_done() {
    let mut app = app();
    open_setup(&mut app);
    checks_arrive(&mut app);
    app.handle(press(KeyCode::Char(' ')));
    for _ in 0..4 {
        app.handle(press(KeyCode::Down));
    }
    app.handle(press(KeyCode::Enter));
    app.handle(press(KeyCode::Down));
    app.handle(press(KeyCode::Enter));

    assert_eq!(app.handle(press(KeyCode::Enter)), None);
    assert_eq!(
        app.handle(press(KeyCode::Char('b'))),
        Some(Effect::Setup(SetupCommand::Cancel))
    );
    assert_eq!(app.screen, Screen::Setup);

    app.setup.installs = vec![(LocalSessionRuntime::Codex, InstallState::Interrupted)];
    assert!(!app.install_running());
    assert_eq!(app.handle(press(KeyCode::Enter)), None);
    assert_eq!(app.screen, Screen::Main);
    assert_eq!(app.flow, None);
}

mod groups {
    use super::{app, press, submit};
    use crate::tui::app::{App, Effect, GroupChoice, Notice, Screen};
    use crate::tui::groups::{
        ActionProgress, GroupCommand, GroupList, GroupStatus, GroupSummary, Outcome,
    };
    use crossterm::event::KeyCode;
    use std::time::Instant;

    fn group(group_id: &str, title: &str, status: GroupStatus, state: &str) -> GroupSummary {
        GroupSummary {
            group_id: group_id.into(),
            title: title.into(),
            status,
            state: state.into(),
            running_actors: Some(0),
        }
    }

    fn with_groups(app: &mut App, groups: Vec<GroupSummary>) {
        let mut list = GroupList::default();
        list.record(Ok(groups), Instant::now());
        app.set_groups(list);
    }

    fn three() -> Vec<GroupSummary> {
        vec![
            group("g_a", "alpha", GroupStatus::Running, "active"),
            group("g_b", "beta", GroupStatus::Paused, "paused"),
            group("g_c", "gamma", GroupStatus::Offline, "active"),
        ]
    }

    fn open(app: &mut App) {
        assert_eq!(submit(app, "/groups"), None);
        assert_eq!(app.screen, Screen::Groups);
    }

    fn selected(app: &App) -> Option<&str> {
        app.groups_view.selected.as_deref()
    }

    #[test]
    fn main_selects_by_id_and_enter_does_not_fall_to_a_neighbour() {
        let mut app = app();
        with_groups(&mut app, three());
        app.handle(press(KeyCode::Down));
        assert_eq!(selected(&app), Some("g_b"));
        assert!(app.want().members.is_none());
        app.handle(press(KeyCode::Enter));
        assert_eq!(app.screen, Screen::Groups);
        assert_eq!(app.want().members.as_deref(), Some("g_b"));
        app.handle(press(KeyCode::Char('b')));
        with_groups(&mut app, vec![three()[0].clone()]);
        app.handle(press(KeyCode::Enter));
        assert_eq!(app.screen, Screen::Main);
        assert_eq!(selected(&app), Some("g_b"));
        submit(&mut app, "/g");
        assert_eq!(app.screen, Screen::Groups);
        assert_eq!(selected(&app), Some("g_a"));
    }

    #[test]
    fn each_lifecycle_state_shows_its_available_actions() {
        let mut app = app();
        with_groups(&mut app, three());
        open(&mut app);
        assert_eq!(
            app.group_choices(),
            [GroupChoice::Tasks, GroupChoice::Start, GroupChoice::Stop]
        );
        app.handle(press(KeyCode::Esc));
        app.handle(press(KeyCode::Down));
        app.handle(press(KeyCode::Enter));
        assert_eq!(
            app.group_choices(),
            [GroupChoice::Tasks, GroupChoice::Resume, GroupChoice::Stop]
        );
        app.handle(press(KeyCode::Esc));
        app.handle(press(KeyCode::Down));
        app.handle(press(KeyCode::Enter));
        assert_eq!(
            app.group_choices(),
            [GroupChoice::Tasks, GroupChoice::Start, GroupChoice::Stop]
        );
        with_groups(
            &mut app,
            vec![group("g_c", "gamma", GroupStatus::Stopped, "stopped")],
        );
        assert_eq!(
            app.group_choices(),
            [GroupChoice::Tasks, GroupChoice::Start]
        );
    }

    #[test]
    fn a_group_whose_agents_cannot_be_observed_keeps_stop() {
        let mut unknown = group("g_unknown", "unknown", GroupStatus::Unknown, "active");
        unknown.running_actors = None;
        let mut stopped = group("g_stopped", "stopped", GroupStatus::Stopped, "stopped");
        stopped.running_actors = None;
        for summary in [unknown, stopped] {
            let mut app = app();
            with_groups(&mut app, vec![summary]);
            open(&mut app);
            assert_eq!(
                app.group_choices(),
                [GroupChoice::Tasks, GroupChoice::Start, GroupChoice::Stop]
            );
        }
    }

    fn sent(app: &mut App) -> GroupCommand {
        if app.groups_view.choice != GroupChoice::Stop {
            app.handle(press(KeyCode::Down));
            app.handle(press(KeyCode::Down));
        }
        app.handle(press(KeyCode::Enter));
        app.handle(press(KeyCode::Down));
        match app.handle(press(KeyCode::Enter)) {
            Some(Effect::Group(command)) => command,
            other => panic!("expected an action, got {other:?}"),
        }
    }

    #[test]
    fn failed_and_unconfirmed_actions_say_so() {
        let mut app = app();
        with_groups(&mut app, three());
        open(&mut app);
        let command = sent(&mut app);
        app.set_action(ActionProgress {
            running: None,
            last: Some((command, Outcome::Failed("runtime_error: no runtime".into()))),
        });
        assert_eq!(
            app.notice,
            Some(Notice::Error(
                "Could not stop alpha: runtime_error: no runtime".into()
            ))
        );
        let command = sent(&mut app);
        let nonce = app.want().nonce;
        app.set_action(ActionProgress {
            running: None,
            last: Some((command, Outcome::Unknown("request timed out".into()))),
        });
        assert_eq!(
            app.notice,
            Some(Notice::Error(
                "alpha: stop not confirmed (request timed out); check its state.".into()
            ))
        );
        assert!(app.want().nonce > nonce);
    }
}

#[test]
fn command_candidates_are_visible_filtered_and_explicitly_chosen() {
    let mut app = app();
    type_text(&mut app, "/s");
    assert_eq!(
        app.candidates()
            .iter()
            .map(|index| super::COMMANDS[*index].0)
            .collect::<Vec<_>>(),
        ["/sessions", "/setup"]
    );
    app.handle(press(KeyCode::Down));
    assert_eq!(app.completion_index(), 1);
    app.handle(press(KeyCode::Esc));
    assert!(app.candidates().is_empty());
    assert_eq!(app.input, "/s");
    app.handle(press(KeyCode::Tab));
    assert_eq!(app.input, "/setup");
    assert_eq!(app.screen, Screen::Main);
    assert!(matches!(
        app.handle(press(KeyCode::Enter)),
        Some(Effect::Setup(SetupCommand::Check { .. }))
    ));
}

#[test]
fn editing_moves_by_utf8_boundaries_and_never_changes_screen() {
    let mut app = app();
    type_text(&mut app, "/he日lp");
    app.handle(press(KeyCode::Left));
    app.handle(press(KeyCode::Left));
    app.handle(press(KeyCode::Backspace));
    assert_eq!(app.input, "/help");
    app.handle(press(KeyCode::Home));
    app.handle(press(KeyCode::Delete));
    assert_eq!(app.input, "help");
    app.handle(press(KeyCode::Char('/')));
    app.handle(control('e', KeyEventKind::Press));
    assert_eq!(app.input_cursor, app.input.len());
    app.handle(control('a', KeyEventKind::Press));
    assert_eq!(app.input_cursor, 0);
    assert_eq!(app.screen, Screen::Main);
    app.handle(press(KeyCode::Enter));
    assert_eq!(app.screen, Screen::Help);
}

fn pending_app() -> App {
    use crate::tui::groups::{GroupStatus, GroupSummary};
    use crate::tui::pending::{Count, Page, Row, Snapshot};
    use cccc_contracts::Event as LedgerEvent;
    use cccc_contracts::reply_question::Question;
    use serde_json::json;
    use std::time::Instant;

    let mut app = app();
    app.groups.record(
        Ok(vec![GroupSummary {
            group_id: "g1".into(),
            title: "Group one".into(),
            status: GroupStatus::Running,
            state: "active".into(),
            running_actors: Some(1),
        }]),
        Instant::now(),
    );
    app.groups_view.selected = Some("g1".into());
    app.pending_summary
        .groups
        .insert("g1".into(), Count::Fresh(1));
    app.handle(press(KeyCode::Enter));
    for _ in 0..3 {
        app.handle(press(KeyCode::Down));
    }
    app.handle(press(KeyCode::Enter));
    assert_eq!(app.screen, Screen::Pending);
    let question = Question::from_request(
        &json!({"v":1,"prompt":"Which?","options":[{"label":"A choice"},{"label":"B choice"}]}),
        "Context",
    )
    .expect("valid fixture question");
    let mut event = LedgerEvent::new("chat.message", "g1");
    event.by = "peer".into();
    event.data = json!({"text":question.text(),"question":question,"to":["user"],"message_mode":"request_reply"}).as_object().expect("fixture event data").clone();
    let status = json!({"obligation_status":{"user":{"reply_requested":true,"replied":false,"cancelled":false}},"user_request":{"question":"valid","requester":"available"}});
    let row = Row::from_event(event, Some(&status));
    let request = app.want().pending.expect("pending request");
    app.set_pending(Snapshot {
        request: Some(request),
        page: Some(Page {
            rows: vec![row],
            before: None,
            has_more: false,
            total: 1,
            detail_status: None,
        }),
        last_ok: Some(Instant::now()),
        error: None,
    });
    app
}

#[test]
fn pending_answer_requires_an_explicit_selection_and_send_and_retries_identically() {
    use crate::tui::pending::{Outcome, Progress};
    let mut app = pending_app();
    app.handle(press(KeyCode::Enter));
    assert!(
        app.confirming(),
        "the detail must be painted before queued input"
    );
    assert_eq!(app.handle(press(KeyCode::Enter)), None); // choose A
    assert_eq!(app.handle(press(KeyCode::Enter)), None); // repeated Enter cannot send
    for _ in 0..3 {
        app.handle(press(KeyCode::Down));
    }
    let Some(Effect::Reply(command)) = app.handle(press(KeyCode::Enter)) else {
        panic!("send must produce one reply")
    };
    let command = *command;
    assert_eq!(command.answer.option_id.as_deref(), Some("A"));
    assert_eq!(
        app.handle(press(KeyCode::Enter)),
        None,
        "cannot send while the first is in flight"
    );
    app.set_reply_progress(Progress {
        last: Some((command.clone(), Outcome::Uncertain)),
    });
    assert_eq!(
        app.handle(press(KeyCode::Enter)),
        Some(Effect::Reply(Box::new(command.clone())))
    );
    app.set_reply_progress(Progress {
        last: Some((command, Outcome::Recorded)),
    });
    assert_eq!(
        app.handle(press(KeyCode::Enter)),
        None,
        "a recorded answer cannot be sent again"
    );
}

#[test]
fn pending_retry_unlocks_only_when_the_daemon_checked_for_the_previous_answer() {
    use crate::tui::pending::{Outcome, Progress};
    for (code, resolves) in [
        ("invalid_source_event", true),
        ("requester_unavailable", true),
        ("requester_unknown", true),
        ("unsupported_request_source", true),
        ("question_unavailable", true),
        ("invalid_args", false),
        ("invalid_answer", false),
        ("permission_denied", false),
        ("idempotency_conflict", false),
    ] {
        let mut app = pending_app();
        app.handle(press(KeyCode::Enter));
        app.handle(press(KeyCode::Enter));
        for _ in 0..3 {
            app.handle(press(KeyCode::Down));
        }
        let Some(Effect::Reply(command)) = app.handle(press(KeyCode::Enter)) else {
            panic!("send expected")
        };
        let command = *command;
        app.set_reply_progress(Progress {
            last: Some((command.clone(), Outcome::Uncertain)),
        });
        assert_eq!(
            app.handle(press(KeyCode::Enter)),
            Some(Effect::Reply(Box::new(command.clone())))
        );
        app.set_reply_progress(Progress {
            last: Some((command, Outcome::Rejected(code.into()))),
        });
        let draft = app.current_reply_draft().expect("draft");
        assert_eq!(draft.uncertain, !resolves, "{code}");
        assert_eq!(draft.attempt.is_none(), resolves, "{code}");
        assert!(draft.selection.is_some(), "{code}: selection kept");
    }
}

#[test]
fn pending_details_mark_recommendations_and_name_a_saved_choice() {
    use cccc_contracts::reply_question::Recommendation;
    use ratatui::{Terminal, backend::TestBackend};
    use std::time::Instant;

    let mut app = pending_app();
    app.handle(press(KeyCode::Enter));
    app.pending_view
        .detail
        .as_mut()
        .expect("detail")
        .question
        .as_mut()
        .expect("question")
        .recommended = Some(Recommendation {
        option_id: "A".into(),
        reason: "The shorter path".into(),
    });
    let screen = |app: &App| {
        let mut terminal = Terminal::new(TestBackend::new(60, 16)).expect("test terminal");
        terminal
            .draw(|frame| crate::tui::view::render(frame, app, Instant::now()))
            .expect("draw");
        let buffer = terminal.backend().buffer();
        (0..16)
            .map(|y| (0..60).map(|x| buffer[(x, y)].symbol()).collect::<String>())
            .collect::<Vec<_>>()
            .join("\n")
    };
    assert!(screen(&app).contains("A. (recommended) A choice"));
    app.handle(press(KeyCode::Enter));
    app.pending_view.detail.as_mut().expect("detail").status =
        crate::tui::pending::Status::Answered;
    app.handle(press(KeyCode::End));
    let rendered = screen(&app);
    assert!(rendered.contains("Saved draft:"));
    assert!(rendered.contains("A. A choice"));
}

#[test]
fn pending_detail_shows_sending_until_its_own_answer_is_confirmed() {
    use crate::tui::pending::{Outcome, Progress, Status};
    use ratatui::{Terminal, backend::TestBackend};
    use std::time::Instant;

    let mut app = pending_app();
    app.handle(press(KeyCode::Enter));
    app.handle(press(KeyCode::Enter));
    for _ in 0..3 {
        app.handle(press(KeyCode::Down));
    }
    let Some(Effect::Reply(command)) = app.handle(press(KeyCode::Enter)) else {
        panic!("send expected")
    };
    let command = *command;
    app.pending_view.detail.as_mut().expect("detail").status = Status::Answered;
    let mut terminal = Terminal::new(TestBackend::new(60, 16)).expect("test terminal");
    let screen = |terminal: &mut Terminal<TestBackend>, app: &App| {
        terminal
            .draw(|frame| crate::tui::view::render(frame, app, Instant::now()))
            .expect("draw");
        let buffer = terminal.backend().buffer();
        (0..16)
            .map(|y| (0..60).map(|x| buffer[(x, y)].symbol()).collect::<String>())
            .collect::<Vec<_>>()
            .join("\n")
    };
    let pending = screen(&mut terminal, &app);
    assert!(pending.contains("Sending..."));
    assert!(!pending.contains("Answer recorded"));
    app.set_reply_progress(Progress {
        last: Some((command, Outcome::Recorded)),
    });
    assert!(screen(&mut terminal, &app).contains("Answer recorded: A. A choice"));
}

#[test]
fn pending_editor_keeps_the_cursor_visible_in_a_long_multiline_answer() {
    use ratatui::{Terminal, backend::TestBackend};
    use std::time::Instant;

    let mut app = pending_app();
    app.handle(press(KeyCode::Enter));
    app.handle(press(KeyCode::Down));
    app.handle(press(KeyCode::Down));
    app.handle(press(KeyCode::Enter));
    let answer = format!("first | 日本語\n{}last", "middle\n".repeat(30));
    app.handle(Event::Paste(answer));
    let screen = |app: &App| {
        let mut terminal = Terminal::new(TestBackend::new(60, 16)).expect("test terminal");
        terminal
            .draw(|frame| crate::tui::view::render(frame, app, Instant::now()))
            .expect("draw");
        let buffer = terminal.backend().buffer();
        (0..16)
            .map(|y| (0..60).map(|x| buffer[(x, y)].symbol()).collect::<String>())
            .collect::<Vec<_>>()
            .join("\n")
    };
    assert!(screen(&app).contains("last|"));
    app.handle(press(KeyCode::Home));
    assert!(screen(&app).contains("|first |"));
    app.handle(press(KeyCode::End));
    assert!(screen(&app).contains("last|"));
}

#[test]
fn pending_entry_focus_returns_to_tasks_when_the_count_clears() {
    use crate::tui::pending::Count;
    let mut app = pending_app();
    app.handle(press(KeyCode::Esc));
    assert_eq!(app.groups_view.choice, super::GroupChoice::Pending);
    let mut summary = app.pending_summary.clone();
    summary.groups.insert("g1".into(), Count::Fresh(0));
    app.set_pending_summary(summary);
    assert_eq!(app.groups_view.choice, super::GroupChoice::Tasks);

    let mut app = pending_app();
    let mut summary = app.pending_summary.clone();
    summary.groups.insert("g1".into(), Count::Fresh(0));
    app.set_pending_summary(summary);
    app.handle(press(KeyCode::Esc));
    assert_eq!(app.groups_view.choice, super::GroupChoice::Tasks);
}
