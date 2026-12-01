use cccc_contracts::{Actor, DaemonRequest, DaemonResponse};
use cccc_core::{GroupStore, HomeLayout, context::ContextStore};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use tempfile::TempDir;

struct Board {
    _dir: TempDir,
    home: HomeLayout,
    group: String,
}
impl Board {
    fn new() -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        let home = HomeLayout::from_path(dir.path()).expect("home");
        let store = GroupStore::new(home.clone()).expect("store");
        let mut group = store.create("tracker test", "").expect("group");
        group.actors.push(Actor::new("peer"));
        store.save(&group).expect("save");
        Self {
            _dir: dir,
            home,
            group: group.group_id,
        }
    }
    fn call(&self, op: &str, mut args: Value) -> DaemonResponse {
        args["group_id"] = json!(self.group);
        cccc_daemon::handle_request(
            &self.home,
            &DaemonRequest {
                v: 1,
                op: op.into(),
                args: args.as_object().expect("object").clone(),
            },
        )
    }
    fn ok(&self, op: &str, args: Value) -> Value {
        let response = self.call(op, args);
        assert!(response.ok, "{op}: {:?}", response.error);
        json!(response.result)
    }
    fn tasks(&self) -> Vec<serde_json::Map<String, Value>> {
        ContextStore::new(self.home.clone())
            .expect("context")
            .load(&self.group)
            .expect("load")
            .tasks
    }
}

#[test]
fn tagged_sources_preserve_legacy_backlog_and_never_prompt_tracker_writeback() {
    let b = Board::new();
    let backlog = json!({"scope_key":"s1","path":"BACKLOG.md","entry_id":"0123456789ab"});
    let gh = json!({"kind":"tracker","provider":"github","instance":"org/repo","key":"12","url":"https://github.com/org/repo/issues/12","title_at_import":"Release","synced_at":"2026-12-01T00:00:00Z"});
    for source in [
        backlog.clone(),
        json!({"kind":"backlog","scope_key":"s1","path":"BACKLOG.md","entry_id":"0123456789ab"}),
        gh.clone(),
    ] {
        b.ok(
            "context_sync",
            json!({"ops":[{"op":"task.create","title":"Source","source":source}]}),
        );
    }
    let tasks = b.tasks();
    let completion = |index: usize| {
        b.ok(
            "context_sync",
            json!({"ops":[{"op":"task.move","task_id":tasks[index]["id"],"status":"done"}]}),
        )
    };
    assert_eq!(
        completion(0)["backlog_followup"][0]["source"]["entry_id"],
        backlog["entry_id"]
    );
    assert!(completion(2).get("backlog_followup").is_none());
    for invalid in [
        json!({"kind":"other","scope_key":"s1","path":"B","entry_id":"0123456789ab"}),
        json!({"url":"javascript:bad"}),
    ] {
        let mut source = gh.clone();
        for (k, v) in invalid.as_object().expect("patch") {
            source[k] = v.clone();
        }
        assert!(
            !b.call(
                "context_sync",
                json!({"ops":[{"op":"task.update","task_id":tasks[2]["id"],"source":source}]})
            )
            .ok
        );
    }
}

// A single-use local HTTP transport records the actual method, target and auth.
// No request can reach Jira, and under-calling the fixture never blocks a test.
fn site(responses: Vec<Value>) -> (String, mpsc::Receiver<(String, String)>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("local fixture");
    let addr = listener.local_addr().expect("address");
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for data in responses {
            let (mut stream, _) = listener.accept().expect("request");
            let lines: Vec<_> = BufReader::new(&stream)
                .lines()
                .map_while(Result::ok)
                .take_while(|l| !l.is_empty())
                .collect();
            let auth = lines
                .iter()
                .find_map(|line| {
                    line.split_once(':')
                        .filter(|(name, _)| name.eq_ignore_ascii_case("authorization"))
                        .map(|(_, v)| v.trim().to_owned())
                })
                .unwrap_or_default();
            if tx.send((lines[0].clone(), auth)).is_err() {
                return;
            }
            let body = data.to_string();
            write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).expect("serve");
        }
    });
    (format!("http://{addr}/jira"), rx)
}
fn issue(key: &str, title: &str, state: &str, parent: Option<&str>) -> Value {
    json!({"key":key,"fields":{"summary":title,"description":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"First line"}]},{"type":"paragraph","content":[{"type":"text","text":"Next line"}]}]},"status":{"name":state,"statusCategory":{"key":if state=="In Progress" {"indeterminate"}else{"done"}}},"priority":{"name":"High"},"parent":parent.map(|key|json!({"key":key}))}})
}

#[test]
fn jira_cloud_lists_pages_imports_once_across_callers_and_refreshes_with_a_revision() {
    let b = Board::new();
    let parent = issue("ENG-1", "Parent", "In Progress", None);
    let child = issue("ENG-42", "Child", "In Progress", Some("ENG-1"));
    let updated = issue("ENG-42", "Revised", "Canceled", Some("ENG-1"));
    let (instance, requests) = site(vec![
        json!({"issues":[child.clone()],"nextPageToken":"p2"}),
        json!({"issues":[parent.clone()],"isLast":true}),
        parent,
        child,
        updated,
    ]);
    b.ok("tracker_settings_set",json!({"jira":{"mode":"cloud","site":instance,"email":"a@example.org","token":"fixture","project":"ENG"}}));
    let page = b.ok("tracker_list", json!({"provider":"jira","query":"Child"}));
    assert_eq!(page["issues"][0]["key"], "ENG-42");
    assert_eq!(page["next_cursor"], "p2");
    assert_eq!(
        b.ok(
            "tracker_list",
            json!({"provider":"jira","query":"Child","cursor":"p2"})
        )["next_cursor"],
        Value::Null
    );
    let import = |key: &str, by: &str| {
        b.ok(
            "tracker_import",
            json!({"provider":"jira","instance":instance,"key":key,"by":by}),
        )
    };
    let parent_id = import("ENG-1", "user")["task_id"].clone();
    let id = import("ENG-42", "user")["task_id"].clone();
    assert_eq!(
        import("ENG-42", "peer"),
        json!({"task_id":id,"reused":true})
    );
    let task = b
        .tasks()
        .into_iter()
        .find(|t| t["id"] == id)
        .expect("child");
    assert_eq!(task["client_request_id"], format!("jira:{instance}:ENG-42"));
    assert_eq!(task["status"], "active");
    assert_eq!(task["priority"], "high");
    assert_eq!(task["parent_id"], parent_id);
    assert!(task.get("assignee").is_none_or(Value::is_null));
    assert!(
        task["notes"]
            .as_str()
            .expect("notes")
            .contains("First line\nNext line")
    );
    assert!(
        task["notes"]
            .as_str()
            .expect("notes")
            .contains(&format!("{instance}/browse/ENG-42"))
    );
    b.ok("context_sync",json!({"ops":[{"op":"task.update","task_id":id,"outcome":"local outcome","checklist":[{"text":"local check"}]}]}));
    let refresh = |rev: &Value| b.call("tracker_refresh", json!({"task_id":id,"if_task_rev":rev}));
    assert_eq!(
        refresh(&task["rev"]).error.expect("stale").code,
        "task_conflict"
    );
    let before = b
        .tasks()
        .into_iter()
        .find(|t| t["id"] == id)
        .expect("before");
    assert!(refresh(&before["rev"]).ok);
    let after = b
        .tasks()
        .into_iter()
        .find(|t| t["id"] == id)
        .expect("after");
    assert_eq!(after["status"], "archived");
    assert_eq!(after["title"], "Revised");
    assert_eq!(after["source"]["title_at_import"], "Child");
    assert_eq!(after["outcome"], "local outcome");
    assert_eq!(after["checklist"][0]["text"], "local check");
    assert_eq!(b.tasks().len(), 2);
    let calls: Vec<_> = (0..5)
        .map(|_| {
            requests
                .recv_timeout(std::time::Duration::from_secs(2))
                .expect("expected Jira read")
        })
        .collect();
    assert_eq!(calls.len(), 5);
    assert!(
        calls
            .iter()
            .all(|(line, auth)| line.starts_with("GET /jira/rest/api/3/")
                && auth == "Basic YUBleGFtcGxlLm9yZzpmaXh0dXJl")
    );
    assert!(calls[0].0.contains("search/jql?") && calls[1].0.contains("nextPageToken=p2"));
}

#[test]
fn jira_settings_bind_credentials_to_the_group_and_site_and_hide_them_on_every_read() {
    let b = Board::new();
    let (site, requests) = site(vec![json!({"issues":[],"startAt":0,"total":0})]);
    let config = json!({"site":site,"project":"OPS","mode":"server","token":"fixture-only-pat"});
    let configured = b.ok(
        "tracker_settings_set",
        json!({"jira":config,"github_repo":"Org/Repo"}),
    );
    assert_eq!(configured["github_repo"], "org/repo");
    assert_eq!(configured["jira"]["configured"], true);
    for op in ["tracker_settings_get", "tracker_settings_set"] {
        assert_eq!(
            b.call(op, json!({"by":"peer","jira":config}))
                .error
                .expect("denied")
                .code,
            "permission_denied"
        );
    }
    assert_eq!(b.ok("tracker_settings_get", json!({})), configured);
    assert!(
        !configured.to_string().contains("fixture-only-pat")
            && configured["jira"].get("token").is_none()
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let file = b
            .home
            .root()
            .join("state/secrets/trackers")
            .join(format!("{}.json", b.group));
        assert_eq!(
            std::fs::metadata(file)
                .expect("secret")
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }
    let mut change = config.clone();
    change["token"] = json!("");
    b.ok("tracker_settings_set", json!({"jira":change}));
    change["site"] = json!("https://different.example.org");
    assert!(!b.call("tracker_settings_set", json!({"jira":change})).ok);
    assert_eq!(b.ok("tracker_settings_get", json!({})), configured);
    assert!(
        !b.call(
            "tracker_import",
            json!({"provider":"jira","instance":site,"key":"OTHER-1"})
        )
        .ok
    );
    assert_eq!(
        b.call("tracker_list", json!({"by":"outsider","provider":"jira"}))
            .error
            .expect("denied")
            .code,
        "permission_denied"
    );
    b.ok("tracker_list", json!({"provider":"jira"}));
    let (line, auth) = requests
        .recv_timeout(std::time::Duration::from_secs(2))
        .expect("search");
    assert!(line.starts_with("GET /jira/rest/api/2/search?"));
    assert_eq!(auth, "Bearer fixture-only-pat");
    assert_eq!(
        b.ok("tracker_settings_set", json!({"jira":null}))["jira"],
        Value::Null
    );
}

#[cfg(unix)]
#[test]
fn github_uses_gh_get_and_maps_issue_state_labels_and_identity() {
    use std::os::unix::fs::PermissionsExt;
    if std::env::var_os("T997_GH_FIXTURE").is_none() {
        let dir = tempfile::tempdir().expect("bin");
        let gh = dir.path().join("gh");
        std::fs::write(&gh,r#"#!/bin/sh
case " $* " in
  *" --method GET "*) ;;
  *) exit 4 ;;
esac
case " $* " in
  *" search/issues "*)
    echo '{"total_count":1,"items":[{"repository_url":"https://api.github.com/repos/org/repo","number":12,"title":"Weekly report","state":"open","labels":[{"name":"priority: high"}]}]}' ;;
  *" repos/org/repo/issues/12 "*)
    echo '{"repository_url":"https://api.github.com/repos/org/repo","number":12,"title":"Weekly report","body":"Release details","state":"closed","state_reason":"not_planned","labels":[{"name":"P1"}]}' ;;
  *) exit 5 ;;
esac
"#).expect("fake gh");
        std::fs::set_permissions(gh, std::fs::Permissions::from_mode(0o700)).expect("executable");
        let name = "github_uses_gh_get_and_maps_issue_state_labels_and_identity";
        let out = std::process::Command::new(std::env::current_exe().expect("test binary"))
            .args(["--exact", name, "--nocapture"])
            .env("PATH", dir.path())
            .env("T997_GH_FIXTURE", "1")
            .output()
            .expect("isolated gh");
        assert!(
            out.status.success() && String::from_utf8_lossy(&out.stdout).contains("1 passed"),
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        return;
    }
    let b = Board::new();
    b.ok("tracker_settings_set", json!({"github_repo":"Org/Repo"}));
    let list = b.ok(
        "tracker_list",
        json!({"provider":"github","query":"weekly"}),
    );
    assert_eq!(list["issues"][0]["key"], "12");
    assert_eq!(list["issues"][0]["status"], "planned");
    assert_eq!(list["issues"][0]["priority"], "high");
    assert!(
        !b.call(
            "tracker_import",
            json!({"provider":"github","key":"12","instance":"other/repo"})
        )
        .ok
    );
    let args = json!({"provider":"github","key":"12","instance":"org/repo"});
    let first = b.ok("tracker_import", args.clone());
    assert_eq!(first["reused"], false);
    assert_eq!(b.ok("tracker_import", args)["reused"], true);
    let task = &b.tasks()[0];
    assert_eq!(task["status"], "archived");
    assert_eq!(task["priority"], "high");
    assert_eq!(
        task["source"]["url"],
        "https://github.com/org/repo/issues/12"
    );
    assert_eq!(task["client_request_id"], "github:org/repo:12");
}

#[test]
fn failed_source_read_or_an_id_collision_leaves_the_task_intact() {
    let board = Board::new();
    let (site, _calls) = site(vec![json!({"errorMessages":["private upstream detail"]})]);
    board.ok(
        "tracker_settings_set",
        json!({"jira":{"mode":"server","site":site,"token":"fixture-only","project":"ENG"}}),
    );
    let request = json!({"provider":"jira","instance":site,"key":"ENG-5"});
    let bad = board
        .call("tracker_import", request.clone())
        .error
        .expect("unreadable source");
    assert_eq!(bad.code, "tracker_read_failed");
    assert!(!bad.message.contains("private upstream detail"));
    assert!(board.tasks().is_empty());
    board.ok("context_sync",json!({"ops":[{"op":"task.create","title":"Local task","client_request_id":format!("jira:{site}:ENG-5")}]}));
    let before = board.tasks();
    assert_eq!(
        board
            .call("tracker_import", request)
            .error
            .expect("reserved ID")
            .code,
        "tracker_source_conflict"
    );
    assert_eq!(board.tasks(), before);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn changing_a_connection_while_an_issue_is_loading_prevents_its_import() {
    use cccc_client::DaemonClient;
    use std::time::Duration;
    let board = Board::new();
    let listener = TcpListener::bind("127.0.0.1:0").expect("fixture");
    let site = format!("http://{}", listener.local_addr().expect("address"));
    board.ok(
        "tracker_settings_set",
        json!({"jira":{"mode":"server","site":site,"token":"fixture","project":"ENG"}}),
    );
    let (connected, reading) = tokio::sync::oneshot::channel();
    let (release, resume) = mpsc::channel();
    let fixture = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("reader");
        for line in BufReader::new(&stream).lines().map_while(Result::ok) {
            if line.is_empty() {
                break;
            }
        }
        let _ = connected.send(());
        resume
            .recv_timeout(Duration::from_secs(6))
            .expect("release read");
        let body = issue("ENG-5", "Former connection", "In Progress", None).to_string();
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .expect("respond");
    });
    let daemon = tokio::spawn(cccc_daemon::run(board.home.clone()));
    let client = DaemonClient::new(board.home.clone());
    tokio::time::timeout(Duration::from_secs(6), async {
        while !cccc_daemon::DaemonPaths::new(board.home.clone())
            .address
            .exists()
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("daemon startup");
    let request = |op: &str, mut args: Value| {
        args["group_id"] = json!(board.group);
        DaemonRequest {
            v: 1,
            op: op.into(),
            args: args.as_object().expect("object").clone(),
        }
    };
    let importing = request(
        "tracker_import",
        json!({"provider":"jira","instance":site,"key":"ENG-5"}),
    );
    let remote = DaemonClient::new(board.home.clone());
    let import =
        tokio::spawn(async move { remote.call(&importing).await.expect("import response") });
    tokio::time::timeout(Duration::from_secs(5), reading)
        .await
        .expect("started HTTP read")
        .expect("fixture");
    let disconnect = tokio::time::timeout(
        Duration::from_secs(2),
        client.call(&request("tracker_settings_set", json!({"jira":null}))),
    )
    .await
    .expect("group permit released during HTTP read")
    .expect("IPC");
    assert!(disconnect.ok);
    release.send(()).expect("release");
    fixture.join().expect("fixture");
    assert_eq!(
        import
            .await
            .expect("join")
            .error
            .expect("connection changed")
            .code,
        "tracker_source_changed"
    );
    assert!(board.tasks().is_empty());
    client
        .call(&DaemonRequest {
            v: 1,
            op: "shutdown".into(),
            args: Default::default(),
        })
        .await
        .expect("shutdown");
    daemon.await.expect("join").expect("stopped");
}
