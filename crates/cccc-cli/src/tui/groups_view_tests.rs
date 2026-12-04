use crate::tui::app::App;
use crate::tui::groups::{
    ActionProgress, GroupList, GroupStatus, GroupSummary, Member, MemberList, MemberState,
};
use crate::tui::test_support::{context, running};
use crate::tui::view::render;
use crossterm::event::{Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers};
use ratatui::Terminal;
use ratatui::backend::TestBackend;
use std::time::Instant;

fn press(app: &mut App, code: KeyCode) {
    app.handle(Event::Key(KeyEvent::new_with_kind(
        code,
        KeyModifiers::NONE,
        KeyEventKind::Press,
    )));
}

fn type_command(app: &mut App, command: &str) {
    for ch in command.chars() {
        press(app, KeyCode::Char(ch));
    }
    press(app, KeyCode::Enter);
}

fn group(
    group_id: &str,
    title: &str,
    status: GroupStatus,
    state: &str,
    running: u64,
) -> GroupSummary {
    GroupSummary {
        group_id: group_id.into(),
        title: title.into(),
        status,
        state: state.into(),
        running_actors: Some(running),
    }
}

fn app_with(groups: Vec<GroupSummary>) -> App {
    let mut app = App::new(context(), running());
    let mut list = GroupList::default();
    list.record(Ok(groups), Instant::now());
    app.set_groups(list);
    type_command(&mut app, "/groups");
    app
}

fn member(id: &str, runtime: &str, role: &str, native: bool, state: MemberState) -> Member {
    Member {
        id: id.into(),
        runtime: runtime.into(),
        role: role.into(),
        native,
        state,
        startup_generation: String::new(),
    }
}

fn with_members(app: &mut App, group_id: &str, members: Vec<Member>) {
    let mut list = MemberList::default();
    list.record(group_id, Ok(members), Instant::now());
    app.members = list;
}

fn draw_rows(app: &App, width: u16, height: u16) -> Vec<String> {
    let mut terminal = Terminal::new(TestBackend::new(width, height)).expect("test terminal");
    terminal
        .draw(|frame| render(frame, app, Instant::now()))
        .expect("draw");
    let buffer = terminal.backend().buffer();
    (0..height)
        .map(|y| {
            (0..width)
                .map(|x| buffer[(x, y)].symbol())
                .collect::<String>()
                .trim_end()
                .to_owned()
        })
        .collect()
}

fn demo() -> Vec<GroupSummary> {
    vec![
        group("g_dev", "cccc-dev", GroupStatus::Running, "active", 2),
        group("g_docs", "docs", GroupStatus::Paused, "paused", 1),
        group("g_new", "empty", GroupStatus::Offline, "active", 0),
    ]
}

#[test]
fn long_group_identity_and_stale_state_remain_visible_on_a_small_screen() {
    let title = "long-group-".repeat(9);
    let mut app = app_with(vec![group(
        "g_long",
        &title,
        GroupStatus::Running,
        "active",
        2,
    )]);
    with_members(
        &mut app,
        "g_long",
        vec![
            member("one", "Codex", "foreman", false, MemberState::Running),
            member("two", "Claude Code", "peer", true, MemberState::Ready),
            member("three", "Pi", "peer", true, MemberState::Ready),
        ],
    );
    app.groups.record(Err("offline".into()), Instant::now());
    let rows = draw_rows(&app, 60, 16);
    assert_eq!(
        format!("{}{}", rows[0].trim_start(), rows[1].trim_start()),
        title
    );
    assert!(rows[2].contains("not updated (last ok"));
    assert!(rows[3].contains("g_long"));
    assert!(rows.iter().any(|line| line.contains("Start group")));
    assert!(rows.iter().any(|line| line.contains("Stop group")));
    assert!(rows.iter().any(|line| line.contains("one")));
    assert!(rows.iter().any(|line| line.contains("+2 more")));

    press(&mut app, KeyCode::Down);
    press(&mut app, KeyCode::Down);
    press(&mut app, KeyCode::Enter);
    let confirmation = draw_rows(&app, 60, 16);
    assert!(confirmation[0].contains("not updated (last ok"));
    assert!(confirmation[2].contains("Stop"));
    assert!(confirmation[3].contains("g_long"));
}

#[test]
fn confirmations_name_the_group_and_the_effect() {
    let mut app = app_with(demo());
    with_members(
        &mut app,
        "g_dev",
        vec![member(
            "codex-1",
            "Codex",
            "foreman",
            false,
            MemberState::Running,
        )],
    );
    press(&mut app, KeyCode::Down);
    press(&mut app, KeyCode::Down);
    press(&mut app, KeyCode::Enter);
    let rows = draw_rows(&app, 80, 16);
    assert_eq!(rows[2], " Stop cccc-dev?");
    assert_eq!(rows[3], " g_dev  State active | 2 agents running");
    assert_eq!(rows[4], "");
    // No native members, so nothing is said about them.
    assert_eq!(rows[5], " Its managed agents stop.");
    assert_eq!(rows[6], "");
    assert!(rows[11].starts_with(" > Cancel"));
    assert!(rows[12].contains("Stop group"));
    assert_eq!(rows[15], " Up/Down choose   Enter select   Esc cancel");

    press(&mut app, KeyCode::Esc);
    press(&mut app, KeyCode::Esc);
    press(&mut app, KeyCode::Down);
    press(&mut app, KeyCode::Enter);
    press(&mut app, KeyCode::Down);
    press(&mut app, KeyCode::Enter);
    let rows = draw_rows(&app, 60, 16);
    assert_eq!(rows[2], " Resume docs?");
    // Members not read yet: they may be native, so they are covered.
    let body = words(&rows[5..9]);
    assert!(
        body.contains("Delivery resumes and its enabled agents run"),
        "{body}"
    );
    assert!(
        body.contains("native members can receive from this group again"),
        "{body}"
    );
    assert!(rows[11].starts_with(" > Cancel"));
    assert!(rows[12].contains("Resume group"));
    assert_eq!(rows[15], " Up/Down choose   Enter select   Esc cancel");
}

fn words(rows: &[String]) -> String {
    rows.iter()
        .flat_map(|row| row.split_whitespace())
        .collect::<Vec<_>>()
        .join(" ")
}

#[test]
fn a_running_action_is_shown_and_reported_if_cccc_stops_first() {
    let mut app = app_with(demo());
    press(&mut app, KeyCode::Down);
    press(&mut app, KeyCode::Down);
    press(&mut app, KeyCode::Enter);
    press(&mut app, KeyCode::Down);
    let Some(crate::tui::app::Effect::Group(command)) = app.handle(Event::Key(
        KeyEvent::new_with_kind(KeyCode::Enter, KeyModifiers::NONE, KeyEventKind::Press),
    )) else {
        panic!("Enter sends");
    };
    app.set_action(ActionProgress {
        running: Some(command),
        last: None,
    });
    let rows = draw_rows(&app, 80, 16);
    assert_eq!(rows[15], " Stopping cccc-dev...   Esc back");
    assert_eq!(
        super::unanswered_receipt(&app).as_deref(),
        Some("Stopping cccc-dev had not finished when CCCC stopped; check the group's state.")
    );
}
