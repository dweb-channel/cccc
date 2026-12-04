use super::{receipt, render};
use crate::host_state::{AgentsResult, ShutdownReport, StopResult};
use crate::tui::app::{App, Screen};
use crate::tui::groups::{GroupList, GroupStatus, GroupSummary};
use crate::tui::test_support::{context, running, source};
use cccc_contracts::local_session::{LocalSessionRuntime, LocalSessionSource};
use crossterm::event::{Event, KeyCode, KeyEvent, KeyEventKind, KeyModifiers};
use ratatui::Terminal;
use ratatui::backend::TestBackend;
use std::time::{Duration, Instant};
use unicode_width::UnicodeWidthStr;

fn app() -> App {
    App::new(context(), running())
}

fn with_sessions(app: &mut App, sources: Vec<LocalSessionSource>, now: Instant) {
    app.sessions.record(Ok(sources), now);
}

fn group(group_id: &str, title: &str, status: GroupStatus, running: u64) -> GroupSummary {
    GroupSummary {
        group_id: group_id.into(),
        title: title.into(),
        status,
        state: "active".into(),
        running_actors: Some(running),
    }
}

fn with_groups(app: &mut App, groups: Vec<GroupSummary>, now: Instant) {
    let mut list = GroupList::default();
    list.record(Ok(groups), now);
    app.set_groups(list);
}

fn draw(app: &App, width: u16, height: u16, now: Instant) -> Terminal<TestBackend> {
    let mut terminal = Terminal::new(TestBackend::new(width, height)).expect("test terminal");
    terminal
        .draw(|frame| render(frame, app, now))
        .expect("draw");
    terminal
}

/// Screen rows as text, with the cell after a wide character dropped so a row
/// reads the way it looks.
fn screen_rows(terminal: &Terminal<TestBackend>) -> Vec<String> {
    let buffer = terminal.backend().buffer();
    (0..buffer.area.height)
        .map(|y| {
            let mut row = String::new();
            let mut x = 0;
            while x < buffer.area.width {
                let symbol = buffer[(x, y)].symbol();
                row.push_str(symbol);
                x += u16::try_from(symbol.width().max(1)).expect("cell width");
            }
            row.trim_end().to_owned()
        })
        .collect()
}

fn row_with<'a>(rows: &'a [String], needle: &str) -> &'a str {
    rows.iter()
        .find(|row| row.contains(needle))
        .unwrap_or_else(|| panic!("no row contains {needle:?}: {rows:#?}"))
}

#[test]
fn overflowing_lists_keep_routes_and_controls_on_the_smallest_screen() {
    let now = Instant::now();
    let mut app = app();
    with_groups(
        &mut app,
        (0..10)
            .map(|i| {
                group(
                    &format!("g_{i}"),
                    &format!("group-{i}"),
                    GroupStatus::Stopped,
                    0,
                )
            })
            .collect(),
        now,
    );
    with_sessions(
        &mut app,
        (0..10)
            .map(|i| source(LocalSessionRuntime::Pi, &format!("/srv/{i}"), "", true))
            .collect(),
        now,
    );
    let rows = screen_rows(&draw(&app, 60, 16, now));
    assert!(
        rows.iter()
            .any(|row| row.contains("more") && !row.contains("/sessions"))
    );
    assert!(row_with(&rows, "/sessions shows all").contains("more"));
    assert!(row_with(&rows, "group-0").starts_with(" > "));
    assert!(rows[13].contains("Enter open"));
    assert!(rows[15].starts_with(" >"));
    for _ in 0..8 {
        app.handle(press(KeyCode::Down));
    }
    let rows = screen_rows(&draw(&app, 60, 16, now));
    assert!(row_with(&rows, "group-8").starts_with(" > "), "{rows:#?}");
}

#[test]
fn unavailable_and_stale_lists_expose_freshness_and_keep_old_data() {
    let first = Instant::now();
    let mut app = app();
    app.groups.record(Err("daemon unavailable".into()), first);
    app.sessions.record(Err("daemon unavailable".into()), first);
    let rows = screen_rows(&draw(&app, 80, 24, first));
    assert!(row_with(&rows, "Groups").ends_with("not available"));
    assert!(row_with(&rows, "Native sessions").ends_with("not available"));
    assert!(row_with(&rows, "Could not read groups").contains("daemon unavailable"));
    assert!(row_with(&rows, "Could not read sessions").contains("daemon unavailable"));
    assert!(!rows.iter().any(|row| row.contains("known")));
    with_groups(
        &mut app,
        vec![group("g", "alpha", GroupStatus::Running, 1)],
        first,
    );
    with_sessions(
        &mut app,
        vec![source(LocalSessionRuntime::Claude, "/srv/app", "", true)],
        first,
    );
    app.groups.record(Err("offline".into()), first);
    app.sessions.record(Err("offline".into()), first);
    let rows = screen_rows(&draw(&app, 80, 24, first + Duration::from_secs(12)));
    assert!(row_with(&rows, "Groups").contains("last ok 12s ago"));
    assert!(row_with(&rows, "Native sessions").contains("last ok 12s ago"));
    assert!(
        rows.iter().any(|row| row.contains("alpha"))
            && rows.iter().any(|row| row.contains("/srv/app"))
    );
    assert!(super::shows_age(&app));
}

#[test]
fn unicode_and_terminal_controls_do_not_escape_their_columns() {
    let now = Instant::now();
    let mut app = app();
    with_sessions(
        &mut app,
        vec![
            source(
                LocalSessionRuntime::Codex,
                "/srv/日本語のとても長いプロジェクト名前/さらに深いディレクトリ",
                "",
                true,
            ),
            source(
                LocalSessionRuntime::Claude,
                "/srv/x\u{1b}[2J",
                "red\u{1b}[31m title\nnext",
                false,
            ),
        ],
        now,
    );
    let rows = screen_rows(&draw(&app, 60, 16, now));
    let wide = row_with(&rows, "/srv/日本語");
    assert!(wide.contains("...") && wide.contains("ready"));
    assert_eq!(wide.width(), row_with(&rows, "----").width());
    assert!(!rows.join("\n").contains('\u{1b}'));
    for ch in "/sessions".chars() {
        app.handle(press(KeyCode::Char(ch)));
    }
    app.handle(press(KeyCode::Enter));
    app.handle(press(KeyCode::Down));
    app.handle(press(KeyCode::Enter));
    let rows = screen_rows(&draw(&app, 60, 24, now));
    assert!(row_with(&rows, "red[31m title next").contains("title"));
    assert!(!rows.join("\n").contains('\u{1b}'));
}

#[test]
fn help_lists_commands_and_scrolls_to_the_headless_exit() {
    let now = Instant::now();
    let mut app = app();
    app.screen = Screen::Help;
    let rows = screen_rows(&draw(&app, 60, 16, now));
    assert!(row_with(&rows, "/groups").contains("Open the selected group"));
    assert!(row_with(&rows, "/sessions").contains("Browse native sessions"));
    assert!(!rows.iter().any(|row| row.contains("/restart")));
    app.context.local_restart = true;
    let with_restart = screen_rows(&draw(&app, 60, 16, now));
    assert!(row_with(&with_restart, "/restart").contains("Restart CCCC"));
    assert_eq!(rows[15], " Up/Down scroll   Esc back");
    app.handle(press(KeyCode::End));
    let rows = screen_rows(&draw(&app, 60, 16, now));
    assert_eq!(
        row_with(&rows, "cccc --headless"),
        "   cccc --headless (or cccc web)"
    );
    assert!(rows.iter().any(|row| row.contains("cccc sessions disable")));
    app.handle(press(KeyCode::Char('b')));
    assert_eq!(app.screen, Screen::Main);
}

#[test]
fn small_terminal_retains_an_explicit_way_out() {
    let now = Instant::now();
    let mut app = app();
    let rows = screen_rows(&draw(&app, 40, 10, now));
    assert_eq!(rows[0], "Terminal too small (need 60x16). Ctrl+C");
    assert_eq!(rows[1], "stops CCCC.");
    assert_eq!(rows[9], "Resize to continue.");
    assert!(screen_rows(&draw(&app, 80, 15, now))[0].starts_with("Terminal too small"));
    for screen in [
        Screen::Groups,
        Screen::Sessions,
        Screen::Tasks,
        Screen::Help,
        Screen::Setup,
    ] {
        app.screen = screen;
        let rows = screen_rows(&draw(&app, 40, 10, now));
        assert!(rows[0].contains("Ctrl+C"));
        assert!(
            !rows[9].starts_with(" >"),
            "a secondary page has no command input"
        );
    }
}

fn press(code: KeyCode) -> Event {
    Event::Key(KeyEvent::new_with_kind(
        code,
        KeyModifiers::NONE,
        KeyEventKind::Press,
    ))
}

#[test]
fn the_receipt_reports_what_actually_stopped() {
    let log = std::path::PathBuf::from("/home/me/.cccc/daemon/ccccd.log");
    assert_eq!(
        receipt(&ShutdownReport {
            web: StopResult::Stopped,
            daemon: StopResult::Stopped,
            agents: AgentsResult::Confirmed {
                plain: true,
                stopped: 3,
                kept: 0,
                uncertain: 0,
                review_owners: vec![]
            },
            log_path: log.clone(),
        }),
        "CCCC stopped.\n  Web     stopped\n  Daemon  stopped\n  Agents  stopped 3"
    );
    assert_eq!(
        receipt(&ShutdownReport {
            web: StopResult::Stopped,
            daemon: StopResult::Stopped,
            agents: AgentsResult::Confirmed {
                plain: false,
                stopped: 0,
                kept: 2,
                uncertain: 0,
                review_owners: vec![]
            },
            log_path: log.clone(),
        }),
        "CCCC stopped.\n  Web     stopped\n  Daemon  stopped\n  Agents  kept 2 running; start CCCC again to reattach them"
    );
    assert_eq!(
        receipt(&ShutdownReport {
            web: StopResult::Stopped,
            daemon: StopResult::Stopped,
            agents: AgentsResult::Confirmed {
                plain: true,
                stopped: 0,
                kept: 0,
                uncertain: 0,
                review_owners: vec![]
            },
            log_path: log.clone(),
        }),
        "CCCC stopped.\n  Web     stopped\n  Daemon  stopped"
    );
    // Uncertain agents are a problem worth the log path, and are never counted as stopped.
    assert_eq!(
        receipt(&ShutdownReport {
            web: StopResult::Stopped,
            daemon: StopResult::Stopped,
            agents: AgentsResult::Confirmed {
                plain: true,
                stopped: 1,
                kept: 0,
                uncertain: 2,
                review_owners: vec![]
            },
            log_path: log.clone(),
        }),
        format!(
            "CCCC stopped with problems.\n  Web     stopped\n  Daemon  stopped\n  Agents  stopped 1; 2 may still be running; run `cccc daemon stop` to stop them\n  Log     {}",
            std::path::Path::new("/home/me/.cccc/daemon/ccccd.log").display()
        )
    );
    // An agent a session owner still holds: another stop first, the owner's review command
    // as the fallback.
    assert_eq!(
        receipt(&ShutdownReport {
            web: StopResult::Stopped,
            daemon: StopResult::Stopped,
            agents: AgentsResult::Confirmed {
                plain: true,
                stopped: 1,
                kept: 0,
                uncertain: 1,
                review_owners: vec!["2cabc7edcb3940eaa8e2c06dd258b4a1".into()]
            },
            log_path: log.clone(),
        }),
        format!(
            "CCCC stopped with problems.\n  Web     stopped\n  Daemon  stopped\n  Agents  stopped 1; 1 may still be running; run `cccc daemon stop` to stop them; if it cannot confirm them, run `cccc daemon process-recovery --owner session --owner-id 2cabc7edcb3940eaa8e2c06dd258b4a1 list`\n  Log     {}",
            std::path::Path::new("/home/me/.cccc/daemon/ccccd.log").display()
        )
    );
    // The same counts after a kept stop, which another terminal may have asked for: another
    // plain stop would also stop the agents kept, so only the review command is named.
    let owner = "2cabc7edcb3940eaa8e2c06dd258b4a1";
    for kept in [0, 1] {
        let kept_line = if kept > 0 {
            "kept 1 running; start CCCC again to reattach them; "
        } else {
            ""
        };
        assert_eq!(
            receipt(&ShutdownReport {
                web: StopResult::Stopped,
                daemon: StopResult::Stopped,
                agents: AgentsResult::Confirmed {
                    plain: false,
                    stopped: 1,
                    kept,
                    uncertain: 1,
                    review_owners: vec![owner.into()]
                },
                log_path: log.clone(),
            }),
            format!(
                "CCCC stopped with problems.\n  Web     stopped\n  Daemon  stopped\n  Agents  stopped 1; {kept_line}1 may still be running; to review, run `cccc daemon process-recovery --owner session --owner-id {owner} list`\n  Log     {}",
                std::path::Path::new("/home/me/.cccc/daemon/ccccd.log").display()
            )
        );
        assert_eq!(
            receipt(&ShutdownReport {
                web: StopResult::Stopped,
                daemon: StopResult::Stopped,
                agents: AgentsResult::Confirmed {
                    plain: false,
                    stopped: 1,
                    kept,
                    uncertain: 1,
                    review_owners: vec![]
                },
                log_path: log.clone(),
            }),
            format!(
                "CCCC stopped with problems.\n  Web     stopped\n  Daemon  stopped\n  Agents  stopped 1; {kept_line}1 may still be running\n  Log     {}",
                std::path::Path::new("/home/me/.cccc/daemon/ccccd.log").display()
            )
        );
    }
    assert_eq!(
        receipt(&ShutdownReport {
            web: StopResult::Stopped,
            daemon: StopResult::Stopped,
            agents: AgentsResult::Unconfirmed,
            log_path: log.clone(),
        }),
        format!(
            "CCCC stopped with problems.\n  Web     stopped\n  Daemon  stopped\n  Agents  not confirmed; some may still be running; start CCCC again to reattach any that are, or stop them with `cccc daemon stop`\n  Log     {}",
            std::path::Path::new("/home/me/.cccc/daemon/ccccd.log").display()
        )
    );
    assert_eq!(
        receipt(&ShutdownReport {
            web: StopResult::Stopped,
            daemon: StopResult::KeptExternal { pid: Some(7) },
            agents: AgentsResult::NotOwned,
            log_path: log.clone(),
        }),
        "CCCC stopped.\n  Web     stopped\n  Daemon  kept running (external, pid 7)"
    );
    assert_eq!(
        receipt(&ShutdownReport {
            web: StopResult::Stopped,
            daemon: StopResult::Failed {
                message: "did not stop\nin time".into(),
            },
            agents: AgentsResult::NotOwned,
            log_path: log,
        }),
        format!(
            "CCCC stopped with problems.\n  Web     stopped\n  Daemon  failed: did not stop in time\n  Log     {}",
            std::path::Path::new("/home/me/.cccc/daemon/ccccd.log").display()
        )
    );
}
