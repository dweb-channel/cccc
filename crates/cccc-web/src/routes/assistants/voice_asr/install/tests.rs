use super::*;
use crate::routes::assistants::voice_asr::payload::{Pinned, current_version, pin_count};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::SystemTime;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const MODEL: &str = "test_model";
const UNUSED_URL: &str = "http://127.0.0.1:9/unused";

struct Fixture {
    _temp: tempfile::TempDir,
    home: HomeLayout,
    root: PathBuf,
}

fn fixture() -> Fixture {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    home.initialize().expect("initialize");
    let root = model_dir(&home, MODEL);
    Fixture {
        _temp: temp,
        home,
        root,
    }
}

impl Fixture {
    /// Lists the test model with one plain file, `model.bin`, expected to hold `expected`.
    fn list_model(&self, url: &str, expected: &[u8]) {
        let mut artifact = plain("", "model.bin", expected);
        artifact["url"] = json!(url);
        self.list_artifacts(vec![artifact], &["model.bin"]);
    }

    fn list_artifacts(&self, artifacts: Vec<Value>, required: &[&str]) {
        let manifest = json!({"voice_secretary_asr_models":[{
            "model_id":MODEL,"kind":"asr","required_files":required,"artifacts":artifacts
        }]});
        cccc_core::fs::write_json(
            &self.home.root().join("config/voice-models.json"),
            &manifest,
        )
        .expect("manifest");
    }

    fn model(&self) -> Model {
        catalog(&self.home)
            .expect("catalog")
            .remove(MODEL)
            .expect("model")
    }

    fn status(&self) -> Value {
        model_status(&self.home, &self.model())
    }

    async fn run_install(&self) -> Value {
        install(Arc::new(start(&self.home, MODEL).expect("start install"))).await;
        self.status()
    }

    async fn install_dir_after_install(&self) -> PathBuf {
        let status = self.run_install().await;
        assert_eq!(status["status"], "ready", "{status}");
        PathBuf::from(status["install_dir"].as_str().expect("install dir"))
    }

    fn state(&self) -> Value {
        serde_json::from_slice(&fs::read(self.root.join(INSTALL_STATE)).expect("state"))
            .expect("state JSON")
    }

    fn write_state(&self, state: Value) {
        cccc_core::fs::write_json(&self.root.join(INSTALL_STATE), &state).expect("write state");
    }

    fn ready_at(&self, payload_dir: &str) {
        self.write_state(json!({"status":"ready","payload_dir":payload_dir,"installed_at":"t"}));
    }

    /// A version directory holding the test model's required file.
    fn version(&self, name: &str) -> PathBuf {
        let dir = self.root.join(name);
        fs::create_dir_all(&dir).expect("version dir");
        fs::write(dir.join("model.bin"), b"model").expect("model file");
        dir
    }

    /// Leaves `kept` as the start of the file expected to hold `expected`, as an interrupted
    /// install does.
    fn keep_part(&self, expected: &[u8], kept: &[u8]) -> PathBuf {
        let part = self
            .root
            .join(RESUME_DIR)
            .join(format!("{}.part", sha(expected)));
        fs::create_dir_all(part.parent().expect("resume dir")).expect("resume dir");
        fs::write(&part, kept).expect("part");
        part
    }

    fn entries(&self) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(&self.root)
            .expect("model dir")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        names.sort();
        names
    }
}

fn plain(base: &str, path: &str, expected: &[u8]) -> Value {
    json!({
        "path":path,"url":format!("{base}/{path}"),"sha256":sha(expected),
        "size_bytes":expected.len(),"archive":""
    })
}

fn sha(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn name(path: &Path) -> String {
    path.file_name()
        .expect("file name")
        .to_string_lossy()
        .into_owned()
}

fn tar_with(files: &[(&str, &[u8])]) -> Vec<u8> {
    let mut builder = tar::Builder::new(Vec::new());
    for (path, bytes) in files {
        let mut header = tar::Header::new_gnu();
        header.set_size(bytes.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, path, *bytes)
            .expect("tar entry");
    }
    builder.into_inner().expect("tar")
}

async fn wait_until(mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !done() {
        assert!(Instant::now() < deadline, "timed out");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

#[derive(Clone)]
enum Reply {
    Body(Vec<u8>),
    Status(u16),
    /// Sends the start of a body of the given length, then nothing more.
    Stall(Vec<u8>, usize),
    /// Sends the body in pieces with a pause before each.
    #[allow(dead_code)]
    Trickle(Vec<Vec<u8>>, Duration),
    /// Answers `Range: bytes=<first>-` requests, as release downloads do.
    Ranged(Ranged),
    /// Redirects to another path, as release links do.
    Redirect(&'static str),
}

#[derive(Clone)]
struct Ranged {
    body: Vec<u8>,
    /// The most bytes one response sends before its connection closes.
    cut: usize,
    /// The most bytes one partial response covers, stated in its `Content-Range`, as a server
    /// may send less than the rest it was asked for.
    span: usize,
    /// Answers a range request with the file from its start, marked as partial.
    misplaced: bool,
    /// The first byte each request asked for; `None` for the whole file.
    starts: Arc<Mutex<Vec<Option<u64>>>>,
}

impl Ranged {
    fn new(body: &[u8]) -> Self {
        Self {
            body: body.to_vec(),
            cut: usize::MAX,
            span: usize::MAX,
            misplaced: false,
            starts: Arc::default(),
        }
    }

    fn starts(&self) -> Vec<Option<u64>> {
        self.starts.lock().expect("starts").clone()
    }

    /// The status, extra headers and body for a request that asked for `range`.
    fn answer(&self, range: Option<u64>) -> (u16, String, Vec<u8>) {
        self.starts.lock().expect("starts").push(range);
        let size = self.body.len();
        match range.map(|first| if self.misplaced { 0 } else { first as usize }) {
            None => (200, String::new(), self.body.clone()),
            Some(first) if first >= size => (
                416,
                format!("Content-Range: bytes */{size}\r\n"),
                Vec::new(),
            ),
            Some(first) => {
                let end = size.min(first.saturating_add(self.span));
                (
                    206,
                    format!("Content-Range: bytes {first}-{}/{size}\r\n", end - 1),
                    self.body[first..end].to_vec(),
                )
            }
        }
    }
}

/// The first byte a `Range: bytes=<first>-` header in `request` asks for.
fn range_start(request: &str) -> Option<u64> {
    request.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        if !name.trim().eq_ignore_ascii_case("range") {
            return None;
        }
        value
            .trim()
            .strip_prefix("bytes=")?
            .strip_suffix('-')?
            .parse()
            .ok()
    })
}

/// Serves fixed replies by path on a local port and returns its base URL.
async fn serve(routes: Vec<(&str, Reply)>) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let base = format!("http://{}", listener.local_addr().expect("address"));
    let routes: HashMap<String, Reply> = routes
        .into_iter()
        .map(|(path, reply)| (path.to_owned(), reply))
        .collect();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let routes = routes.clone();
            tokio::spawn(async move {
                let mut request = Vec::new();
                let mut buffer = [0_u8; 1024];
                while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                    match socket.read(&mut buffer).await {
                        Ok(0) | Err(_) => return,
                        Ok(read) => request.extend_from_slice(&buffer[..read]),
                    }
                }
                let request = String::from_utf8_lossy(&request).into_owned();
                let path = request.split_whitespace().nth(1).unwrap_or("");
                let reply = routes.get(path).cloned().unwrap_or(Reply::Status(404));
                let mut headers = String::new();
                let mut cut = usize::MAX;
                let (status, body, length) = match &reply {
                    Reply::Body(body) => (200, body.clone(), body.len()),
                    Reply::Status(status) => (*status, Vec::new(), 0),
                    Reply::Stall(start, length) => (200, start.clone(), *length),
                    Reply::Trickle(pieces, _) => {
                        (200, Vec::new(), pieces.iter().map(Vec::len).sum())
                    }
                    Reply::Ranged(ranged) => {
                        let (status, range, body) = ranged.answer(range_start(&request));
                        (headers, cut) = (range, ranged.cut);
                        let length = body.len();
                        (status, body, length)
                    }
                    Reply::Redirect(to) => {
                        headers = format!("Location: {to}\r\n");
                        (302, Vec::new(), 0)
                    }
                };
                let head = format!(
                    "HTTP/1.1 {status} Fixture\r\nContent-Length: {length}\r\n{headers}Connection: close\r\n\r\n"
                );
                let _ = socket.write_all(head.as_bytes()).await;
                let _ = socket.write_all(&body[..body.len().min(cut)]).await;
                if let Reply::Trickle(pieces, pause) = &reply {
                    for piece in pieces {
                        tokio::time::sleep(*pause).await;
                        let _ = socket.write_all(piece).await;
                    }
                }
                if matches!(reply, Reply::Stall(..)) {
                    std::future::pending::<()>().await;
                }
            });
        }
    });
    base
}

#[tokio::test]
async fn an_update_that_fails_verification_keeps_the_installed_version() {
    let f = fixture();
    let base = serve(vec![
        ("/a.bin", Reply::Body(b"first".to_vec())),
        ("/b.bin", Reply::Body(b"second".to_vec())),
    ])
    .await;
    let artifacts = |b: &[u8]| vec![plain(&base, "a.bin", b"first"), plain(&base, "b.bin", b)];
    f.list_artifacts(artifacts(b"second"), &["a.bin", "b.bin"]);
    let installed = f.run_install().await;
    assert_eq!(installed["status"], "ready", "{installed}");
    let dir = PathBuf::from(installed["install_dir"].as_str().expect("install dir"));
    // The update expects a new second file after the first has downloaded and been recorded,
    // but the server still serves the old one, of the same size.
    f.list_artifacts(artifacts(b"SECOND"), &["a.bin", "b.bin"]);
    let status = f.run_install().await;
    assert_eq!(status["status"], "ready", "{status}");
    assert_eq!(status["installed_at"], installed["installed_at"]);
    assert_eq!(
        status["installed_manifest_sha256"],
        installed["installed_manifest_sha256"]
    );
    assert_eq!(status["update_available"], true);
    assert_eq!(
        status["last_update_error"]["code"],
        "voice_model_hash_mismatch"
    );
    assert_eq!(status["install_dir"], installed["install_dir"]);
    assert_eq!(fs::read(dir.join("b.bin")).expect("old file"), b"second");
    assert_eq!(f.entries(), [INSTALL_STATE, name(&dir).as_str()]);
}

#[tokio::test]
async fn refused_downloads_leave_a_first_install_failed_and_a_working_install_ready() {
    let f = fixture();
    let base = serve(vec![
        ("/model.bin", Reply::Body(b"model".to_vec())),
        ("/refused.bin", Reply::Status(503)),
    ])
    .await;
    let refused = format!("{base}/refused.bin");
    f.list_model(&refused, b"model");
    let status = f.run_install().await;
    assert_eq!(status["status"], "failed", "{status}");
    assert_eq!(status["installed"], false);
    assert_eq!(status["error"]["code"], "voice_model_download_failed");
    assert_eq!(f.entries(), [INSTALL_STATE]);

    f.list_model(&format!("{base}/model.bin"), b"model");
    let installed = f.run_install().await;
    assert_eq!(installed["status"], "ready", "{installed}");
    let entries = f.entries();
    f.list_model(&refused, b"newer");
    for attempt in 0..3 {
        let status = f.run_install().await;
        assert_eq!(status["status"], "ready", "attempt {attempt}: {status}");
        assert_eq!(status["installed_at"], installed["installed_at"]);
        assert_eq!(
            status["last_update_error"]["code"],
            "voice_model_download_failed"
        );
        assert_eq!(f.entries(), entries, "attempt {attempt}");
    }
}

#[tokio::test]
async fn an_interrupted_update_keeps_the_installed_version_ready_and_continues_later() {
    let f = fixture();
    let newer = b"second, updated";
    let ranged = Ranged::new(newer);
    let base = serve(vec![
        ("/a.bin", Reply::Body(b"first".to_vec())),
        ("/b.bin", Reply::Body(b"second".to_vec())),
        ("/stalled.bin", Reply::Stall(b"sec".to_vec(), newer.len())),
        ("/ranged.bin", Reply::Ranged(ranged.clone())),
    ])
    .await;
    f.list_artifacts(
        vec![
            plain(&base, "a.bin", b"first"),
            plain(&base, "b.bin", b"second"),
        ],
        &["a.bin", "b.bin"],
    );
    let installed = f.run_install().await;
    let dir = PathBuf::from(installed["install_dir"].as_str().expect("install dir"));
    let mut stalled = plain(&base, "b.bin", newer);
    stalled["url"] = json!(format!("{base}/stalled.bin"));
    f.list_artifacts(
        vec![plain(&base, "a.bin", b"first"), stalled.clone()],
        &["a.bin", "b.bin"],
    );
    let task = tokio::spawn(install(Arc::new(
        start(&f.home, MODEL).expect("start update"),
    )));
    // The first file is recorded; the second starts and then stops arriving.
    let part = f.root.join(RESUME_DIR).join(format!("{}.part", sha(newer)));
    wait_until(|| fs::metadata(&part).is_ok_and(|meta| meta.len() == 3)).await;
    task.abort();
    let _ = task.await;
    let lock = install_lock_path(&f.home, MODEL);
    wait_until(|| probe_install_lock(&lock) == LockProbe::Free).await;
    // What a crash at this point leaves: still downloading, still naming the installed version.
    let state = f.state();
    assert_eq!(state["status"], "downloading");
    assert_eq!(state["installed_at"], installed["installed_at"]);
    assert_eq!(state["payload_dir"], name(&dir));
    let status = f.status();
    assert_eq!(status["status"], "ready", "{status}");
    assert_eq!(status["install_dir"], installed["install_dir"]);
    collect_all_garbage(&f.home);
    // What arrived stays for the next install, which asks only for the rest.
    assert_eq!(
        f.entries(),
        [RESUME_DIR, INSTALL_STATE, name(&dir).as_str()]
    );
    assert_eq!(fs::read(&part).expect("kept part"), b"sec");
    stalled["url"] = json!(format!("{base}/ranged.bin"));
    f.list_artifacts(
        vec![plain(&base, "a.bin", b"first"), stalled],
        &["a.bin", "b.bin"],
    );
    let updated = f.install_dir_after_install().await;
    assert_eq!(fs::read(updated.join("b.bin")).expect("new file"), newer);
    assert_eq!(ranged.starts(), [Some(3)]);
    assert_eq!(f.entries(), [INSTALL_STATE, name(&updated).as_str()]);
}

#[tokio::test]
async fn a_dropped_download_continues_where_it_stopped() {
    let f = fixture();
    let body = b"0123456789";
    // Each response stops after four bytes, behind a redirect as on a release link.
    let ranged = Ranged {
        cut: 4,
        ..Ranged::new(body)
    };
    let base = serve(vec![
        ("/release/model.bin", Reply::Redirect("/asset/model.bin")),
        ("/asset/model.bin", Reply::Ranged(ranged.clone())),
    ])
    .await;
    f.list_model(&format!("{base}/release/model.bin"), body);
    let dir = f.install_dir_after_install().await;
    assert_eq!(fs::read(dir.join("model.bin")).expect("model"), body);
    assert_eq!(ranged.starts(), [None, Some(4), Some(8)]);
    assert_eq!(f.entries(), [INSTALL_STATE, name(&dir).as_str()]);
}

#[tokio::test]
async fn progressing_partial_responses_complete_each_artifact_without_spending_the_failure_budget()
{
    let f = fixture();
    let model = b"0123456789";
    let vocab = b"0123456789abcdefghijklmnopqrstuv";
    let spans = Ranged {
        span: 4,
        ..Ranged::new(model)
    };
    let bytes = Ranged {
        span: 1,
        ..Ranged::new(vocab)
    };
    let base = serve(vec![
        ("/model.bin", Reply::Ranged(spans.clone())),
        ("/vocab.bin", Reply::Ranged(bytes.clone())),
    ])
    .await;
    f.list_artifacts(
        vec![
            plain(&base, "model.bin", model),
            plain(&base, "vocab.bin", vocab),
        ],
        &["model.bin", "vocab.bin"],
    );
    f.keep_part(model, b"0123");
    f.keep_part(vocab, b"0");
    let dir = f.install_dir_after_install().await;
    assert_eq!(fs::read(dir.join("model.bin")).expect("model"), model);
    assert_eq!(fs::read(dir.join("vocab.bin")).expect("vocab"), vocab);
    assert_eq!(spans.starts(), [Some(4), Some(8)]);
    let starts = bytes.starts();
    assert_eq!(
        starts,
        (1..vocab.len() as u64).map(Some).collect::<Vec<_>>()
    );
    assert!(starts.len() as u32 > MAX_FAILURES);
}

#[tokio::test]
async fn resumed_artifacts_restart_on_ignored_misplaced_or_exhausted_ranges() {
    let f = fixture();
    let misplaced = Ranged {
        misplaced: true,
        ..Ranged::new(b"vocab")
    };
    let exhausted = Ranged::new(b"token");
    let base = serve(vec![
        ("/model.bin", Reply::Body(b"model".to_vec())),
        ("/vocab.bin", Reply::Ranged(misplaced.clone())),
        ("/token.bin", Reply::Ranged(exhausted.clone())),
    ])
    .await;
    // With no listed size, a complete kept file still asks the server for the next byte.
    let mut token = plain(&base, "token.bin", b"token");
    token
        .as_object_mut()
        .expect("artifact")
        .remove("size_bytes");
    f.list_artifacts(
        vec![
            plain(&base, "model.bin", b"model"),
            plain(&base, "vocab.bin", b"vocab"),
            token,
        ],
        &["model.bin", "vocab.bin", "token.bin"],
    );
    f.keep_part(b"model", b"xy");
    f.keep_part(b"vocab", b"vo");
    f.keep_part(b"token", b"token");
    let dir = f.install_dir_after_install().await;
    for (name, expected) in [
        ("model.bin", b"model"),
        ("vocab.bin", b"vocab"),
        ("token.bin", b"token"),
    ] {
        assert_eq!(
            fs::read(dir.join(name)).expect("installed artifact"),
            expected,
            "{name}"
        );
    }
    assert_eq!(misplaced.starts(), [Some(2), None]);
    assert_eq!(exhausted.starts(), [Some(5), None]);
}

#[tokio::test]
async fn updating_the_legacy_layout_moves_the_model_into_a_version_directory() {
    let f = fixture();
    let archive = tar_with(&[("model.bin", b"unpacked")]);
    let base = serve(vec![("/model.tar", Reply::Body(archive.clone()))]).await;
    f.list_artifacts(
        vec![json!({
            "path":"model.tar","url":format!("{base}/model.tar"),"sha256":sha(&archive),
            "size_bytes":archive.len(),"archive":"tar"
        })],
        &["model.bin"],
    );
    // What older versions left: the model's files and archive in the model directory itself,
    // an interrupted replacement, and the old lock marker.
    fs::create_dir_all(f.root.join(".install-previous-x")).expect("previous");
    fs::write(f.root.join("model.bin"), b"legacy").expect("legacy file");
    fs::write(f.root.join("model.tar"), b"legacy archive").expect("legacy archive");
    fs::write(f.root.join(INSTALL_LOCK), b"1\n").expect("marker");
    f.write_state(json!({
        "model_id":MODEL,"status":"ready","installed_at":"2026-01-01T00:00:00Z",
        "manifest_sha256":"legacy"
    }));
    assert_eq!(f.status()["install_dir"], json!(f.root));
    let begun = begin_install(f.home.clone(), MODEL.into())
        .await
        .expect("begin install");
    assert_eq!(begun["status"], "downloading", "{begun}");
    let lock = install_lock_path(&f.home, MODEL);
    wait_until(|| probe_install_lock(&lock) == LockProbe::Free).await;
    let status = f.status();
    assert_eq!(status["status"], "ready", "{status}");
    let dir = PathBuf::from(status["install_dir"].as_str().expect("install dir"));
    assert_eq!(dir.parent(), Some(f.root.as_path()));
    assert_eq!(fs::read(dir.join("model.bin")).expect("model"), b"unpacked");
    assert!(
        !dir.join("model.tar").exists(),
        "the archive goes once unpacked"
    );
    assert_eq!(
        f.entries(),
        [INSTALL_LOCK, INSTALL_STATE, name(&dir).as_str()]
    );
}

#[tokio::test]
async fn an_archive_the_model_requires_stays_after_unpacking() {
    let archive = tar_with(&[("model.bin", b"unpacked")]);
    let base = serve(vec![("/model.tar", Reply::Body(archive.clone()))]).await;
    // The required file may spell the archive's path in any form that resolves to it.
    let mut spellings = vec![
        "models/model.tar",
        "models//model.tar",
        "models/./model.tar",
    ];
    if cfg!(windows) {
        spellings.extend(["models/Model.tar", "models/model.tar."]);
    }
    for spelling in spellings {
        let f = fixture();
        f.list_artifacts(
            vec![json!({
                "path":"models/model.tar","url":format!("{base}/model.tar"),
                "sha256":sha(&archive),"size_bytes":archive.len(),"archive":"tar"
            })],
            &["model.bin", spelling],
        );
        let dir = f.install_dir_after_install().await;
        assert_eq!(fs::read(dir.join("model.bin")).expect("model"), b"unpacked");
        assert_eq!(
            fs::read(dir.join("models/model.tar")).expect(spelling),
            archive
        );
    }
}

/// On Windows a file a native engine holds open cannot be deleted; the switch must not depend on
/// deleting the version it replaced.
#[cfg(windows)]
#[tokio::test]
async fn an_update_completes_while_the_replaced_version_is_held_open() {
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_SHARE_READ: u32 = 0x1;
    let f = fixture();
    let base = serve(vec![
        ("/1", Reply::Body(b"one".to_vec())),
        ("/2", Reply::Body(b"two".to_vec())),
    ])
    .await;
    f.list_model(&format!("{base}/1"), b"one");
    let first = f.install_dir_after_install().await;
    // Shared for reading only, as the C runtime opens model files.
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(first.join("model.bin"))
        .expect("hold");
    f.list_model(&format!("{base}/2"), b"two");
    let second = f.install_dir_after_install().await;
    assert_ne!(first, second);
    assert!(first.join("model.bin").exists());
    drop(held);
    collect_all_garbage(&f.home);
    assert!(!first.exists());
    assert_eq!(f.entries(), [INSTALL_STATE, name(&second).as_str()]);
}

#[test]
fn a_pinned_value_is_released_before_its_pin() {
    struct Probe {
        root: PathBuf,
        pins_at_drop: Arc<Mutex<Option<usize>>>,
    }
    impl Drop for Probe {
        fn drop(&mut self) {
            *self.pins_at_drop.lock().expect("probe") = Some(pin_count(&self.root));
        }
    }
    let f = fixture();
    f.list_model(UNUSED_URL, b"model");
    let dir = f.version("payload-a");
    f.ready_at("payload-a");
    let pin = current_version(&f.home, MODEL).expect("version").pin;
    let pins_at_drop = Arc::new(Mutex::new(None));
    let probe = Probe {
        root: dir.clone(),
        pins_at_drop: Arc::clone(&pins_at_drop),
    };
    drop(Pinned::new(probe, pin.expect("pin")));
    assert_eq!(*pins_at_drop.lock().expect("probe"), Some(1));
    assert_eq!(pin_count(&dir), 0);
}

#[cfg(unix)]
#[test]
fn a_lock_that_cannot_be_checked_leaves_the_recorded_download_as_it_is() {
    let f = fixture();
    f.list_model(UNUSED_URL, b"model");
    f.version("payload-a");
    f.write_state(json!({"status":"downloading","payload_dir":"payload-a","installed_at":"t"}));
    let lock = install_lock_path(&f.home, MODEL);
    drop(InstallLock::acquire(&lock).expect("lock file"));
    if deny(&lock) {
        assert_eq!(f.status()["status"], "downloading");
    }
    allow(&lock);
}

#[test]
fn a_failed_install_never_deletes_a_version_directory() {
    let f = fixture();
    f.list_model(UNUSED_URL, b"model");
    let current = f.version("payload-same");
    f.ready_at("payload-same");
    let reader = current_version(&f.home, MODEL).expect("reader");
    // An install whose new version would carry the current version's name...
    let colliding = |f: &Fixture| {
        let mut job = start(&f.home, MODEL).expect("start");
        job.payload_dir = "payload-same".into();
        job
    };
    // ...fails before it downloads anything,
    let job = colliding(&f);
    let refused = VoiceError::new("voice_model_download_failed", "refused");
    finish_failed(&job, &refused).expect("finish");
    drop(job);
    // or when its unpacked files cannot take that name.
    let job = colliding(&f);
    fs::write(job.staging.join("model.bin"), b"new").expect("new file");
    let Commit::NotSwitched(error) = commit(&job, write_state_file) else {
        panic!("expected no switch");
    };
    finish_failed(&job, &error).expect("finish");
    assert!(!job.staging.exists());
    drop(job);
    assert_eq!(
        fs::read(current.join("model.bin")).expect("current"),
        b"model"
    );
    let status = f.status();
    assert_eq!(status["status"], "ready", "{status}");
    assert_eq!(status["install_dir"], json!(current));
    assert_eq!(pin_count(&current), 1);
    drop(reader);
}

#[test]
fn a_new_version_takes_a_name_no_entry_has() {
    let f = fixture();
    fs::create_dir_all(f.root.join("payload-taken")).expect("version");
    fs::create_dir_all(f.root.join(".install-staging-staged")).expect("staging");
    let mut names = vec!["taken", "staged"];
    // A dangling link still takes its name. Windows needs a privilege to create one.
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("/nonexistent", f.root.join("payload-linked")).expect("link");
        names.push("linked");
    }
    names.push("free");
    let mut candidates = names.into_iter();
    let id = claim_staging(&f.root, || candidates.next().expect("candidate").to_owned());
    assert_eq!(id.expect("free name"), "free");
    assert!(f.root.join(".install-staging-free").is_dir());
    let error = claim_staging(&f.root, || "taken".to_owned()).expect_err("no free name");
    assert_eq!(error.code, "voice_model_install_failed");
    // A name that cannot be checked is not free.
    #[cfg(unix)]
    {
        if deny(&f.root) {
            assert!(claim_staging(&f.root, || "unchecked".to_owned()).is_err());
        }
        allow(&f.root);
    }
}

#[tokio::test]
async fn blocking_work_keeps_the_lock_after_its_install_is_cancelled() {
    let f = fixture();
    f.list_model(UNUSED_URL, b"model");
    let lock = install_lock_path(&f.home, MODEL);
    let job = Arc::new(start(&f.home, MODEL).expect("start"));
    let (release, wait) = std::sync::mpsc::channel::<()>();
    let work = blocking(&job, move |_| {
        let _ = wait.recv();
        Ok(())
    });
    drop(work);
    drop(job);
    assert_eq!(probe_install_lock(&lock), LockProbe::Held);
    release.send(()).expect("release");
    wait_until(|| probe_install_lock(&lock) == LockProbe::Free).await;
}

#[cfg(target_os = "linux")]
#[test]
fn a_full_disk_fails_the_download_and_removes_its_part() {
    if !Path::new("/dev/full").exists() {
        return;
    }
    let temp = tempfile::tempdir().expect("tempdir");
    let part = temp.path().join("model.binpart");
    // Every write through this link fails as on a full disk.
    std::os::unix::fs::symlink("/dev/full", &part).expect("link");
    let (sender, receiver) = mpsc::channel(4);
    sender
        .try_send(Chunk::Data(vec![0_u8; 64 * 1024]))
        .expect("chunk");
    sender.try_send(Chunk::Finish).expect("finish");
    let error = write_artifact(&part, Resume::default(), receiver)
        .err()
        .expect("a full disk fails");
    assert_eq!(error.code, "voice_io_error");
    assert!(fs::symlink_metadata(&part).is_err());
}

#[test]
fn progress_writes_keep_the_installed_version() {
    let f = fixture();
    f.list_model(UNUSED_URL, b"model");
    f.version("payload-a");
    f.write_state(json!({
        "status":"ready","payload_dir":"payload-a","installed_at":"t","manifest_sha256":"m",
        "last_update_error":{"code":"earlier"}
    }));
    let kept = Kept::read(&f.root, &payload::read_state(&f.root)).expect("kept");
    let state = progress_state(&f.model(), &kept, 3, Some(0));
    assert_eq!(state["status"], "downloading");
    assert_eq!(state["installed_at"], "t");
    assert_eq!(state["installed_manifest_sha256"], "m");
    assert_eq!(state["payload_dir"], "payload-a");
    assert_eq!(state["last_update_error"]["code"], "earlier");
    assert_eq!(state["current_artifact_path"], "model.bin");
}

#[test]
fn an_install_refuses_to_replace_a_state_it_cannot_use() {
    let f = fixture();
    f.list_model(UNUSED_URL, b"model");
    f.version("payload-a");
    // A state naming no valid directory stays as it is.
    f.write_state(json!({"status":"ready","payload_dir":"../payload-a","installed_at":"t"}));
    let before = fs::read(f.root.join(INSTALL_STATE)).expect("state");
    let error = start(&f.home, MODEL).err().expect("refused");
    assert_eq!(error.code, "voice_model_state_unreadable");
    assert_eq!(fs::read(f.root.join(INSTALL_STATE)).expect("state"), before);
    // So does one this user cannot read, though the directory would let a write replace it.
    #[cfg(unix)]
    {
        f.ready_at("payload-a");
        let state = f.root.join(INSTALL_STATE);
        if deny(&state) {
            let error = start(&f.home, MODEL).err().expect("refused");
            assert_eq!(error.code, "voice_model_state_unreadable");
            allow(&state);
            assert_eq!(f.state()["payload_dir"], "payload-a");
        }
        allow(&state);
        // A link to a missing state is not a missing state, and the link stays.
        fs::remove_file(&state).expect("remove state");
        std::os::unix::fs::symlink(f.root.join("gone.json"), &state).expect("link");
        let error = start(&f.home, MODEL).err().expect("refused");
        assert_eq!(error.code, "voice_model_state_unreadable");
        assert_eq!(f.status()["status"], "failed");
        assert!(
            fs::symlink_metadata(&state)
                .expect("link")
                .file_type()
                .is_symlink()
        );
        fs::remove_file(&state).expect("unlink");
        assert_eq!(f.status()["status"], "not_installed");
    }
}

#[test]
fn reserved_names_are_not_model_ids() {
    for id in [
        ".", "..", ".locks", "_shared", "-model", "model.", "model..",
    ] {
        let f = fixture();
        let manifest = json!({"voice_secretary_asr_models":[{"model_id":id,"artifacts":[]}]});
        cccc_core::fs::write_json(&f.home.root().join("config/voice-models.json"), &manifest)
            .expect("manifest");
        let error = catalog(&f.home).expect_err("rejected");
        assert_eq!(error.code, "voice_model_manifest_invalid", "{id}");
        // Startup cleanup reads the same catalog and touches nothing.
        let staging = f
            .home
            .root()
            .join("cache/voice-models/.locks/.install-staging-x");
        fs::create_dir_all(&staging).expect("staging");
        collect_all_garbage(&f.home);
        assert!(staging.exists(), "{id}");
    }
}

#[cfg(unix)]
#[test]
fn an_overlay_that_cannot_be_read_stops_cleanup() {
    let f = fixture();
    let builtin = catalog(&f.home)
        .expect("built-in catalog")
        .into_keys()
        .next()
        .expect("a built-in model");
    let staging = model_dir(&f.home, &builtin).join(format!("{STAGING_PREFIX}left"));
    fs::create_dir_all(&staging).expect("staging");
    let config = f.home.root().join("config");
    let overlay = config.join("voice-models.json");
    fs::create_dir_all(&config).expect("config");
    // A dangling link is not a missing overlay,
    std::os::unix::fs::symlink(config.join("gone.json"), &overlay).expect("link");
    assert!(catalog(&f.home).is_err());
    collect_all_garbage(&f.home);
    assert!(staging.exists());
    fs::remove_file(&overlay).expect("unlink");
    // and neither is one in a directory that cannot be read.
    fs::write(&overlay, br#"{"voice_secretary_asr_models":[]}"#).expect("overlay");
    if deny(&config) {
        assert!(catalog(&f.home).is_err());
        collect_all_garbage(&f.home);
        assert!(staging.exists());
    }
    allow(&config);
    fs::remove_file(&overlay).expect("remove");
    collect_all_garbage(&f.home);
    assert!(
        !staging.exists(),
        "cleanup runs once the overlay is really absent"
    );
}

#[cfg(unix)]
#[test]
fn cleanup_keeps_every_version_when_the_state_or_a_version_cannot_be_read() {
    for denied in [INSTALL_STATE, "payload-a"] {
        let f = fixture();
        f.list_model(UNUSED_URL, b"model");
        f.version("payload-a");
        f.version("payload-b");
        f.ready_at("payload-a");
        fs::create_dir(f.root.join(".install-staging-x")).expect("staging");
        let path = f.root.join(denied);
        if deny(&path) {
            collect_garbage(&f.root, &f.model(), &payload::read_state(&f.root));
            allow(&path);
            assert!(f.root.join("payload-b").exists(), "{denied}");
            assert!(!f.root.join(".install-staging-x").exists(), "{denied}");
        }
        allow(&path);
    }
}

#[test]
fn cleanup_keeps_only_the_kept_downloads_an_install_will_continue() {
    let f = fixture();
    f.list_artifacts(
        vec![
            plain(UNUSED_URL, "model.bin", b"model"),
            plain(UNUSED_URL, "extra.bin", b"extra"),
        ],
        &["model.bin"],
    );
    // A confirmed current version, so the cleanup also sweeps what is not a version.
    f.version("payload-a");
    f.ready_at("payload-a");
    let fresh = f.keep_part(b"model", b"mo");
    let old = f.keep_part(b"extra", b"ex");
    fs::File::options()
        .write(true)
        .open(&old)
        .expect("old part")
        .set_modified(SystemTime::now() - RESUME_MAX_AGE - Duration::from_secs(60))
        .expect("age the part");
    let unlisted = f.keep_part(b"no longer listed", b"no");
    collect_garbage(&f.root, &f.model(), &payload::read_state(&f.root));
    assert!(fresh.exists());
    assert!(!old.exists());
    assert!(!unlisted.exists());
    // A catalog change leaves nothing to continue, and the directory goes too.
    f.list_model(UNUSED_URL, b"newer");
    collect_garbage(&f.root, &f.model(), &payload::read_state(&f.root));
    assert_eq!(f.entries(), [INSTALL_STATE, "payload-a"]);
}

#[test]
fn startup_cleanup_leaves_a_model_whose_install_runs() {
    let f = fixture();
    f.list_model(UNUSED_URL, b"model");
    let staging = f.root.join(".install-staging-x");
    fs::create_dir_all(&staging).expect("staging");
    let lock = InstallLock::acquire(&install_lock_path(&f.home, MODEL)).expect("lock");
    collect_all_garbage(&f.home);
    assert!(staging.exists());
    drop(lock);
    collect_all_garbage(&f.home);
    assert!(!staging.exists());
}

#[test]
fn the_lock_probe_tells_free_held_and_unknown() {
    let temp = tempfile::tempdir().expect("tempdir");
    let path = temp.path().join("model.lock");
    assert_eq!(probe_install_lock(&path), LockProbe::Free);
    let lock = InstallLock::acquire(&path).expect("lock");
    assert_eq!(probe_install_lock(&path), LockProbe::Held);
    drop(lock);
    assert_eq!(probe_install_lock(&path), LockProbe::Free);
    #[cfg(unix)]
    {
        if deny(&path) {
            assert_eq!(probe_install_lock(&path), LockProbe::Unknown);
        }
        allow(&path);
    }
}

/// Takes away all access; false when this user reads through any mode, as root does.
#[cfg(unix)]
fn deny(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(0o000)).expect("chmod");
    fs::File::open(path).is_err()
}

#[cfg(unix)]
fn allow(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o755));
}
