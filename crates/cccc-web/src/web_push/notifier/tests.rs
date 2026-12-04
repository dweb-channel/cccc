use super::super::crypto::{ReceiverKeys, decrypt};
use super::super::store::NewSubscription;
use super::*;
use aws_lc_rs::agreement::{ECDH_P256, PrivateKey};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use std::sync::atomic::{AtomicU16, Ordering as AtomicOrdering};

fn message(text: &str, data: Value) -> Event {
    let mut event = Event::new("chat.message", "g_cccc");
    event.by = "claude-1".into();
    event.data = data.as_object().cloned().unwrap_or_default();
    event.data.insert("text".into(), json!(text));
    event
}

#[test]
fn an_empty_or_unchanged_paging_cursor_does_not_advance() {
    assert!(!cursor_advances(None, ""));
    assert!(!cursor_advances(None, "   "));
    assert!(!cursor_advances(Some("cursor"), "cursor"));
    assert!(!cursor_advances(Some("cursor"), " cursor "));
    assert!(cursor_advances(None, "cursor"));
    assert!(cursor_advances(Some("cursor"), "older"));
}

fn notifier(home: &HomeLayout) -> Notifier {
    Notifier::new(home.clone(), Sender::new().expect("sender"))
}

fn bind(store: &PushStore, endpoint: &str, owner: Owner) -> Subscription {
    let key = store.ensure_key().expect("key");
    let browser = PrivateKey::generate(&ECDH_P256).expect("browser");
    store
        .bind(
            NewSubscription {
                endpoint: endpoint.into(),
                p256dh: URL_SAFE_NO_PAD
                    .encode(browser.compute_public_key().expect("public").as_ref()),
                auth: URL_SAFE_NO_PAD.encode([1_u8; 16]),
                application_server_key: key,
                origin: "https://cccc.example".into(),
                level: None,
            },
            owner,
            BTreeMap::new(),
        )
        .expect("bind");
    store
        .snapshot()
        .expect("snapshot")
        .expect("key")
        .1
        .into_iter()
        .find(|item| item.endpoint == endpoint)
        .expect("bound")
}

#[test]
fn each_send_is_checked_against_the_current_token_and_binding() {
    let temp = tempfile::tempdir().expect("temp");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    let notifier = notifier(&home);
    let tokens = AccessTokenStore::new(home.clone()).expect("tokens");
    let member = tokens
        .create("ana", vec!["g_allowed".into()], false, None)
        .expect("token");
    let owner = Owner::Token {
        user_id: member.user_id.clone(),
        token_id: member.token_id(),
        created_at: member.created_at.clone(),
    };
    let local = bind(
        &notifier.store,
        "https://fcm.googleapis.com/fcm/send/local",
        Owner::Local,
    );
    let ana = bind(
        &notifier.store,
        "https://fcm.googleapis.com/fcm/send/ana",
        owner.clone(),
    );

    assert!(matches!(
        notifier.permit(&local, "g_any", false),
        Permit::Send
    ));
    assert!(matches!(
        notifier.permit(&ana, "g_allowed", false),
        Permit::Send
    ));
    assert!(matches!(
        notifier.permit(&ana, "g_other", false),
        Permit::Skip
    ));

    // Rebound meanwhile: the old binding is not sent to.
    let rebound = bind(
        &notifier.store,
        "https://fcm.googleapis.com/fcm/send/ana",
        owner,
    );
    assert!(matches!(
        notifier.permit(&ana, "g_allowed", false),
        Permit::Skip
    ));
    assert!(matches!(
        notifier.permit(&rebound, "g_allowed", false),
        Permit::Send
    ));
    notifier
        .store
        .set_level(
            &rebound.endpoint,
            &rebound.owner,
            NotificationLevel::RequestsOnly,
        )
        .expect("edit the existing binding");
    assert!(matches!(
        notifier.permit(&rebound, "g_allowed", false),
        Permit::Skip
    ));
    assert!(matches!(
        notifier.permit(&rebound, "g_allowed", true),
        Permit::Send
    ));

    // A revoked token takes its bindings with it.
    tokens.delete(&member.token_id()).expect("revoke");
    assert!(matches!(
        notifier.permit(&rebound, "g_allowed", false),
        Permit::Gone
    ));
    // The same secret added again is a different owner.
    tokens
        .create("ana", vec!["g_allowed".into()], false, Some(&member.token))
        .expect("recreate");
    let recreated = tokens
        .lookup(&member.token)
        .expect("lookup")
        .expect("token");
    assert_ne!(recreated.created_at, member.created_at);
    assert!(matches!(
        notifier.permit(&rebound, "g_allowed", false),
        Permit::Gone
    ));
}

/// A push service on loopback for one device. It keeps every body it is
/// sent and answers `status`. While that is 0 it holds each request until
/// `release`, then answers 503; unreleased, the sender's timeout ends it.
#[derive(Clone)]
struct Device {
    url: url::Url,
    bodies: Arc<std::sync::Mutex<Vec<Vec<u8>>>>,
    status: Arc<AtomicU16>,
    /// Told when a request arrives.
    #[allow(dead_code)]
    arrived: Arc<tokio::sync::Notify>,
    #[allow(dead_code)]
    release: Arc<tokio::sync::Notify>,
}

impl Device {
    async fn start(status: u16) -> Self {
        let bodies: Arc<std::sync::Mutex<Vec<Vec<u8>>>> = Arc::default();
        let status = Arc::new(AtomicU16::new(status));
        let arrived = Arc::new(tokio::sync::Notify::new());
        let release = Arc::new(tokio::sync::Notify::new());
        let (record, answer) = (Arc::clone(&bodies), Arc::clone(&status));
        let (tell, held) = (Arc::clone(&arrived), Arc::clone(&release));
        let app = axum::Router::new().route(
            "/push",
            axum::routing::post(move |body: axum::body::Bytes| {
                let (record, answer) = (Arc::clone(&record), Arc::clone(&answer));
                let (tell, held) = (Arc::clone(&tell), Arc::clone(&held));
                async move {
                    record.lock().expect("bodies").push(body.to_vec());
                    tell.notify_one();
                    let status = answer.load(AtomicOrdering::SeqCst);
                    if status == 0 {
                        held.notified().await;
                        return axum::http::StatusCode::SERVICE_UNAVAILABLE;
                    }
                    axum::http::StatusCode::from_u16(status).expect("status")
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("listener");
        let url = url::Url::parse(&format!(
            "http://{}/push",
            listener.local_addr().expect("address")
        ))
        .expect("url");
        tokio::spawn(async move {
            axum::serve(listener, app).await.expect("device");
        });
        Self {
            url,
            bodies,
            status,
            arrived,
            release,
        }
    }

    fn tries(&self) -> usize {
        self.bodies.lock().expect("bodies").len()
    }
}

/// A browser subscribed to the notifier, with what it needs to read what it
/// was sent.
struct Browser {
    endpoint: String,
    key: PrivateKey,
    receiver: ReceiverKeys,
    device: Device,
}

impl Browser {
    /// The events it was sent, in order.
    fn received(&self) -> Vec<String> {
        self.device
            .bodies
            .lock()
            .expect("bodies")
            .iter()
            .map(|body| {
                let plain = decrypt(body, &self.key, &self.receiver).expect("decrypt");
                let value: Value = serde_json::from_slice(&plain).expect("json");
                value["notification"]["data"]["event_id"]
                    .as_str()
                    .expect("event")
                    .to_owned()
            })
            .collect()
    }
}

struct Fixture {
    _temp: tempfile::TempDir,
    home: HomeLayout,
    groups: GroupStore,
    notifier: Notifier,
}

impl Fixture {
    /// A notifier started before any browser subscribed.
    fn new() -> Self {
        Self::with_sender(Sender::new().expect("sender"))
    }

    fn with_sender(sender: Sender) -> Self {
        let temp = tempfile::tempdir().expect("temp");
        let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
        home.initialize().expect("initialize");
        let groups = GroupStore::new(home.clone()).expect("groups");
        let notifier = Notifier::new(home.clone(), sender);
        Self {
            _temp: temp,
            home,
            groups,
            notifier,
        }
    }

    fn group(&self) -> String {
        self.groups.create("Group", "").expect("group").group_id
    }

    /// Append `event` to a Group's ledger, as the daemon does.
    fn write(&self, group_id: &str, mut event: Event) -> Event {
        event.group_id = group_id.to_owned();
        ledger::append(&self.groups.ledger_path(group_id).expect("path"), &event).expect("append");
        event
    }

    /// Subscribe a browser now, starting where the ledgers stand, as PUT does.
    async fn subscribe(&mut self, name: &str, status: u16) -> Browser {
        let device = Device::start(status).await;
        let endpoint = format!("https://fcm.googleapis.com/fcm/send/{name}");
        self.notifier
            .sender
            .stand_ins
            .insert(endpoint.clone(), device.url.clone());
        let store = &self.notifier.store;
        let server_key = store.ensure_key().expect("key");
        let key = PrivateKey::generate(&ECDH_P256).expect("browser");
        let p256dh = URL_SAFE_NO_PAD.encode(key.compute_public_key().expect("public").as_ref());
        let auth = URL_SAFE_NO_PAD.encode([5_u8; 16]);
        store
            .bind(
                NewSubscription {
                    endpoint: endpoint.clone(),
                    p256dh: p256dh.clone(),
                    auth: auth.clone(),
                    application_server_key: server_key,
                    origin: "https://cccc.example".into(),
                    level: None,
                },
                Owner::Local,
                starting_points(&self.home, None).expect("starting points"),
            )
            .expect("bind");
        let receiver = ReceiverKeys::parse(&p256dh, &auth).expect("keys");
        Browser {
            endpoint,
            key,
            receiver,
            device,
        }
    }

    fn binding(&self, browser: &Browser) -> String {
        self.subscription(browser).binding
    }

    fn subscription(&self, browser: &Browser) -> Subscription {
        self.notifier
            .store
            .snapshot()
            .expect("read")
            .expect("key")
            .1
            .into_iter()
            .find(|item| item.endpoint == browser.endpoint)
            .expect("bound")
    }

    /// Bring a browser's next try forward to now.
    fn due_now(&mut self, browser: &Browser) {
        let binding = self.binding(browser);
        self.notifier.due.insert(binding, Instant::now());
    }

    /// Run an isolated daemon for this home, which reports open requests.
    async fn daemon(&self) -> tokio::task::JoinHandle<()> {
        let home = self.home.clone();
        let daemon = tokio::spawn(async move {
            cccc_daemon::run(home).await.expect("isolated daemon");
        });
        tokio::time::timeout(Duration::from_secs(10), async {
            while self
                .notifier
                .client
                .call(&DaemonRequest {
                    v: 1,
                    op: "ping".into(),
                    args: Map::new(),
                })
                .await
                .is_err()
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("daemon ready");
        daemon
    }
}

fn to_user(text: &str) -> Event {
    message(text, json!({"to": ["user"]}))
}

fn request(text: &str) -> Event {
    message(
        text,
        json!({"to": ["user"], "message_mode": "request_reply"}),
    )
}

fn answer(to: &Event) -> Event {
    let mut answer = message("done", json!({"to": ["claude-1"], "reply_to": to.id}));
    answer.by = "user".into();
    answer
}

fn ids(events: &[Event]) -> Vec<String> {
    events.iter().map(|event| event.id.clone()).collect()
}

#[tokio::test]
async fn a_binding_is_sent_what_follows_it_from_the_moment_it_is_saved() {
    let mut f = Fixture::new();
    let g = f.group();
    f.write(&g, to_user("before"));
    let a = f.subscribe("a", 201).await;
    // Written after the binding was saved and before the notifier woke.
    let early = f.write(&g, to_user("early"));
    f.notifier.activate().await;
    assert_eq!(a.received(), std::slice::from_ref(&early.id));

    let later = f.write(&g, request("later?"));
    f.notifier.changed(&later).await;
    assert_eq!(a.received(), ids(&[early.clone(), later.clone()]));

    // A browser saved while events wait to be read gets none of them.
    let backlog = f.write(&g, to_user("backlog"));
    let b = f.subscribe("b", 201).await;
    f.notifier.changed(&backlog).await;
    assert_eq!(a.received().last(), Some(&backlog.id));
    assert!(b.received().is_empty());
    let both = f.write(&g, to_user("both"));
    f.notifier.changed(&both).await;
    assert_eq!(a.received().last(), Some(&both.id));
    assert_eq!(b.received(), std::slice::from_ref(&both.id));
}

#[tokio::test]
async fn notification_levels_are_per_browser_and_skipped_messages_are_not_replayed() {
    let mut f = Fixture::new();
    let group = f.group();
    f.write(&group, to_user("before either subscribed"));
    let all = f.subscribe("all-level", 201).await;
    let requests = f.subscribe("requests-level", 201).await;
    f.notifier
        .store
        .set_level(
            &requests.endpoint,
            &Owner::Local,
            NotificationLevel::RequestsOnly,
        )
        .expect("set level");

    let early = f.write(&group, to_user("progress before the notifier wakes"));
    f.notifier.activate().await;
    assert_eq!(all.received(), std::slice::from_ref(&early.id));
    assert!(requests.received().is_empty());

    let progress = f.write(&group, to_user("progress while following"));
    let question = reply_question::Question {
        v: 1,
        context: String::new(),
        prompt: "Which option should ship?".into(),
        options: Vec::new(),
        recommended: None,
    };
    let prompt = f.write(
        &group,
        message(
            &question.text(),
            json!({
                "to": ["user"], "message_mode": "request_reply", "question": question,
            }),
        ),
    );
    f.notifier.changed(&prompt).await;
    assert_eq!(
        all.received(),
        [early.id.clone(), progress.id.clone(), prompt.id.clone()]
    );
    assert_eq!(requests.received(), std::slice::from_ref(&prompt.id));
    assert!(f.notifier.pending.is_empty());

    f.notifier
        .store
        .set_level(&requests.endpoint, &Owner::Local, NotificationLevel::All)
        .expect("restore all");
    f.notifier.sweep().await;
    assert_eq!(requests.received(), std::slice::from_ref(&prompt.id));
    let next = f.write(&group, to_user("progress after switching back"));
    f.notifier.changed(&next).await;
    assert_eq!(requests.received(), [prompt.id, next.id]);
}

#[tokio::test]
async fn a_binding_far_behind_the_newest_events_is_read_forward_from_its_start() {
    let mut f = Fixture::new();
    let g = f.group();
    f.write(&g, to_user("before"));
    let a = f.subscribe("a", 201).await;
    let owed = f.write(&g, to_user("owed"));
    for n in 0..SEEN + 10 {
        f.write(
            &g,
            message(&format!("busy {n}"), json!({"to": ["codex-1"]})),
        );
    }
    f.notifier.activate().await;
    assert_eq!(a.received(), std::slice::from_ref(&owed.id));
}

#[tokio::test]
async fn restarts_only_announce_new_events_even_if_bindings_are_initially_unreadable() {
    let mut f = Fixture::new();
    let group = f.group();
    let browser = f.subscribe("a", 201).await;
    let store = f.home.root().join("web_push.json");
    let mut delivered = Vec::new();

    // The same subscription survives a clean restart and then a damaged store.
    for damaged in [false, true] {
        f.write(&group, to_user("while stopped"));
        let saved = damaged.then(|| {
            let saved = std::fs::read(&store).expect("read");
            std::fs::write(&store, b"{").expect("damage");
            saved
        });
        let mut sender = Sender::new().expect("sender");
        sender.stand_ins = f.notifier.sender.stand_ins.clone();
        f.notifier = Notifier::new(f.home.clone(), sender);
        if let Some(saved) = saved {
            assert!(f.notifier.subscribed().is_err());
            std::fs::write(&store, saved).expect("restore");
            assert!(f.notifier.subscribed().expect("read"));
        }
        f.notifier.activate().await;
        assert_eq!(
            browser.received(),
            delivered,
            "restart with damaged store: {damaged}"
        );
        let next = f.write(&group, to_user("next"));
        f.notifier.changed(&next).await;
        delivered.push(next.id);
        assert_eq!(browser.received(), delivered);
    }
}

#[tokio::test]
async fn a_new_group_is_announced_from_its_start_and_a_long_one_from_its_end() {
    let mut f = Fixture::new();
    f.group();
    let a = f.subscribe("a", 201).await;
    f.notifier.activate().await;

    let created = f.group();
    let mut create = Event::new("group.create", &created);
    create.by = "user".into();
    let create = f.write(&created, create);
    let first = f.write(&created, to_user("first"));
    f.notifier.changed(&create).await;
    assert_eq!(a.received(), std::slice::from_ref(&first.id));

    // One that turns up with a long history was not just created.
    let restored = f.group();
    for n in 0..NEW_GROUP_EVENTS + 1 {
        f.write(&restored, to_user(&format!("restored {n}")));
    }
    f.notifier.sweep().await;
    assert_eq!(a.received().len(), 1);
    let next = f.write(&restored, to_user("next"));
    f.notifier.changed(&next).await;
    assert_eq!(a.received(), ids(&[first, next]));
}

#[tokio::test]
async fn a_group_missing_while_a_browser_subscribes_neither_blocks_it_nor_replays_history() {
    let mut f = Fixture::new();
    let g = f.group();
    let other = f.group();
    let a = f.subscribe("a", 201).await;
    f.notifier.activate().await;
    let old = f.write(&g, to_user("old"));
    f.notifier.changed(&old).await;
    // Its directory is away, as while the Group is being deleted.
    let dir = f.groups.group_dir(&g).expect("dir");
    let away = dir.with_file_name(format!(".{g}.away"));
    std::fs::rename(&dir, &away).expect("move away");
    f.notifier.sweep().await;
    let b = f.subscribe("b", 201).await;
    let since = f.subscription(&b).since;
    assert!(since.contains_key(&other));
    assert!(!since.contains_key(&g));
    // Back again: only what is written now is announced, to both.
    std::fs::rename(&away, &dir).expect("restore");
    let new = f.write(&g, to_user("new"));
    f.notifier.changed(&new).await;
    assert_eq!(b.received(), std::slice::from_ref(&new.id));
    assert_eq!(a.received(), ids(&[old, new]));
}

#[tokio::test]
async fn a_request_waiting_in_a_deleted_group_is_let_go() {
    let mut f = Fixture::new();
    let daemon = f.daemon().await;
    let g = f.group();
    let h = f.group();
    let a = f.subscribe("a", 503).await;
    f.notifier.activate().await;
    let binding = f.binding(&a);
    // Deleted unseen: its next try finds the Group gone and lets it go.
    let asked = f.write(&g, request("deleted?"));
    f.notifier.changed(&asked).await;
    assert_eq!(f.notifier.pending[&binding].len(), 1);
    f.groups.delete(&g).expect("delete");
    f.due_now(&a);
    f.notifier.retry_pending().await;
    assert!(f.notifier.pending.is_empty());
    assert_eq!(a.device.tries(), 1);
    // Seen deleted: it is let go at once.
    let asked = f.write(&h, request("also deleted?"));
    f.notifier.changed(&asked).await;
    assert_eq!(f.notifier.pending[&binding].len(), 1);
    let mut deleted = Event::new("group.deleted", &h);
    deleted.by = "user".into();
    f.notifier.changed(&deleted).await;
    assert!(f.notifier.pending.is_empty());
    daemon.abort();
}

#[tokio::test]
async fn a_request_is_offered_again_while_it_is_open() {
    let mut f = Fixture::new();
    let daemon = f.daemon().await;
    let g = f.group();
    let a = f.subscribe("a", 503).await;
    let binding = f.binding(&a);
    f.notifier.activate().await;

    let asked = f.write(&g, request("again?"));
    f.notifier.changed(&asked).await;
    assert_eq!(a.device.tries(), 1);
    // Not before its time.
    f.notifier.retry_pending().await;
    assert_eq!(a.device.tries(), 1);
    // A try that cannot read the bindings is made again later.
    let store = f.home.root().join("web_push.json");
    let saved = std::fs::read(&store).expect("read");
    std::fs::write(&store, b"{").expect("damage");
    f.notifier.due.insert(binding.clone(), Instant::now());
    f.notifier.retry_pending().await;
    assert!(f.notifier.retry.is_some_and(|at| at > Instant::now()));
    assert_eq!(a.device.tries(), 1);
    std::fs::write(&store, saved).expect("restore");
    f.notifier
        .store
        .set_level(&a.endpoint, &Owner::Local, NotificationLevel::RequestsOnly)
        .expect("switch levels while a request is pending");
    a.device.status.store(201, AtomicOrdering::SeqCst);
    f.due_now(&a);
    f.notifier.retry_pending().await;
    assert_eq!(a.received(), [asked.id.clone(), asked.id.clone()]);
    assert!(f.notifier.pending.is_empty());
    assert!(f.notifier.retry.is_none());
    assert!(!f.notifier.failures.contains_key(&binding));

    // One answered before its next try is not sent again.
    a.device.status.store(503, AtomicOrdering::SeqCst);
    let closed = f.write(&g, request("closed?"));
    f.notifier.changed(&closed).await;
    f.write(&g, answer(&closed));
    a.device.status.store(201, AtomicOrdering::SeqCst);
    let tries = a.device.tries();
    f.due_now(&a);
    f.notifier.retry_pending().await;
    assert_eq!(a.device.tries(), tries);
    assert!(f.notifier.pending.is_empty());
    daemon.abort();
}

#[tokio::test]
async fn the_sender_state_says_whether_this_process_sends() {
    let temp = tempfile::tempdir().expect("temp");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    let runtime = Runtime::default();
    let (stop, _) = broadcast::channel(1);

    let held = take_claim(&home, &runtime, &mut stop.subscribe())
        .await
        .expect("claim");
    assert_eq!(runtime.state(), SenderState::Here);
    // Another process for the same home waits for it.
    let mut stopped = stop.subscribe();
    stop.send(()).expect("stop");
    assert!(take_claim(&home, &runtime, &mut stopped).await.is_none());
    assert_eq!(runtime.state(), SenderState::Elsewhere);
    drop(held);

    // A claim that cannot be made at all.
    let blocked = HomeLayout::from_path(temp.path().join("blocked")).expect("home");
    blocked.initialize().expect("initialize");
    std::fs::create_dir(blocked.root().join("web_push.sender.lock")).expect("block");
    let mut stopped = stop.subscribe();
    stop.send(()).expect("stop");
    assert!(take_claim(&blocked, &runtime, &mut stopped).await.is_none());
    assert_eq!(runtime.state(), SenderState::Unavailable);
}
