use cccc_client::DaemonClient;
use cccc_contracts::Event;
use cccc_core::{GroupStore, HomeLayout};
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::{Arc, Mutex};
use tokio::task::JoinHandle;

mod bridge_log;
mod commands;
mod dingtalk;
mod dingtalk_inbound;
mod dingtalk_outbound;
mod dingtalk_outbound_attachment;
mod dingtalk_outbound_media;
mod dingtalk_outbound_report;
mod dingtalk_streaming;
mod discord;
mod discord_dedup;
mod discord_gateway_proxy;
mod discord_inbound;
mod discord_outbound;
mod discord_reactions;
mod feishu;
mod feishu_inbound;
mod feishu_outbound;
mod inbound_attachments;
mod mattermost;
mod mattermost_inbound;
mod mattermost_outbound;
mod outbound_attachment;
mod outbound_chunks;
mod outbound_message;
mod outbound_stream_state;
mod processing_reactions;
mod slack;
mod slack_inbound;
mod slack_outbound;
mod state;
mod telegram;
mod telegram_inbound;
mod telegram_outbound;
mod wecom;
mod wecom_client;
mod wecom_media;
mod wecom_message;
mod wecom_outbound;
mod weixin;
mod weixin_authorization;
mod weixin_context_tokens;
mod weixin_inbound;
mod weixin_login;
mod weixin_outbound;
mod worker;

use commands::*;
use outbound_message::outbound_text;
pub(crate) use state::set_chat_verbose;
use state::*;
use worker::{Stopper, WorkerHandles, no_op_stopper};

const SELF_COMMIT_PLATFORMS: &[&str] = &["mattermost"];

pub(crate) type ImRequestVersion = (Option<u64>, Option<u64>);

// Shared result writers must check the current platform under the config lock, not a stale startup snapshot.
pub(crate) fn adapter_commits_start_state(platform: Option<&str>) -> bool {
    platform.is_some_and(|platform| SELF_COMMIT_PLATFORMS.contains(&platform))
}

pub(crate) struct ImWorkerRegistry {
    workers: Mutex<HashMap<String, WorkerHandles>>,
    lifecycle_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    restoring: Mutex<HashSet<String>>,
    restore_tasks: Mutex<Vec<JoinHandle<()>>>,
    generations: Arc<Mutex<HashMap<String, u64>>>,
    config_revisions: Mutex<HashMap<String, u64>>,
    next_generation: std::sync::atomic::AtomicU64,
    discord_deduper: Arc<discord_dedup::DiscordMessageDeduper>,
    weixin_logins: weixin_login::LoginRegistry,
    ledger_events: crate::ledger_event_hub::LedgerEventHub,
}

impl ImWorkerRegistry {
    pub(crate) fn new(ledger_events: crate::ledger_event_hub::LedgerEventHub) -> Self {
        Self {
            workers: Mutex::new(HashMap::new()),
            lifecycle_locks: Mutex::new(HashMap::new()),
            restoring: Mutex::new(HashSet::new()),
            restore_tasks: Mutex::new(Vec::new()),
            generations: Arc::new(Mutex::new(HashMap::new())),
            config_revisions: Mutex::new(HashMap::new()),
            next_generation: std::sync::atomic::AtomicU64::new(0),
            discord_deduper: Arc::new(discord_dedup::DiscordMessageDeduper::default()),
            weixin_logins: weixin_login::LoginRegistry::default(),
            ledger_events,
        }
    }

    pub(crate) fn restore_enabled(self: &Arc<Self>, home: HomeLayout, client: DaemonClient) {
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let candidates = restore_candidates(&home);
        if let Ok(mut restoring) = self.restoring.lock() {
            restoring.extend(candidates.iter().map(|(group_id, _)| group_id.clone()));
        }
        for (group_id, _snapshot_config) in candidates {
            let registry = Arc::clone(self);
            let home = home.clone();
            let client = client.clone();
            let task = runtime.spawn(async move {
                let Some((config, version)) = restore_config(&home, &group_id, &registry) else {
                    registry
                        .restoring
                        .lock()
                        .expect("IM restore registry poisoned")
                        .remove(&group_id);
                    return;
                };
                let result = registry
                    .start_with_mode(home.clone(), client, &group_id, &config, true, version)
                    .await;
                // These adapters commit start state under their configuration/generation guard.
                let platform = string(&config, "platform");
                if !adapter_commits_start_state(Some(&platform))
                    && let Err(error) = persist_restore_result(home, &group_id, &result)
                {
                    tracing::warn!(%error, %group_id, "failed to persist restored IM worker state");
                }
                registry
                    .restoring
                    .lock()
                    .expect("IM restore registry poisoned")
                    .remove(&group_id);
                if let Err(error) = result {
                    tracing::warn!(%error, %group_id, "failed to restore enabled IM worker");
                }
            });
            self.restore_tasks
                .lock()
                .expect("IM restore task registry poisoned")
                .push(task);
        }
    }

    pub(crate) async fn start_weixin_login(
        &self,
        home: &HomeLayout,
        group_id: &str,
    ) -> Result<Value, String> {
        self.weixin_logins.start(home, group_id).await
    }

    pub(crate) async fn weixin_login_status(
        &self,
        home: &HomeLayout,
        group_id: &str,
    ) -> Result<Value, String> {
        self.weixin_logins.status(home, group_id).await
    }

    pub(crate) async fn verify_weixin_login(
        &self,
        home: &HomeLayout,
        group_id: &str,
        verify_code: &str,
    ) -> Result<Value, String> {
        self.weixin_logins.verify(home, group_id, verify_code).await
    }

    pub(crate) async fn logout_weixin(
        &self,
        home: &HomeLayout,
        group_id: &str,
    ) -> Result<Value, String> {
        self.stop(group_id).await;
        let store = GroupStore::new(home.clone()).map_err(|error| error.to_string())?;
        cccc_core::im_state::update(&store, group_id, |value| {
            if !value.is_object() {
                *value = json!({});
            }
            let state = value.as_object_mut().expect("IM state initialized");
            state.insert("enabled".into(), Value::Bool(false));
            state.insert("running".into(), Value::Bool(false));
            state.insert("adapter_available".into(), Value::Bool(false));
            state.insert("pid".into(), Value::Null);
            state.insert("last_error".into(), Value::Null);
            state.insert("updated_at".into(), json!(cccc_contracts::utc_now()));
            Ok(())
        })
        .map_err(|error| error.to_string())?;
        if let Some(user_id) = weixin_login::stored_user_id(home, group_id)
            && let Err(error) =
                weixin_authorization::revoke_login_authorization(home, group_id, &user_id)
        {
            return Err(format!(
                "failed to revoke Weixin login authorization: {error}"
            ));
        }
        weixin_login::remove_credentials(home, group_id)
            .map_err(|error| format!("failed to remove Weixin credentials: {error}"))?;
        Ok(json!({
            "status":"logged_out","logged_in":false,"running":false,
            "pid":null,"updated_at":cccc_contracts::utc_now()
        }))
    }

    pub(crate) async fn start(
        &self,
        home: HomeLayout,
        client: DaemonClient,
        group_id: &str,
        config: &Map<String, Value>,
        version: ImRequestVersion,
    ) -> Result<(), String> {
        self.start_with_mode(home, client, group_id, config, false, version)
            .await
    }

    async fn start_with_mode(
        &self,
        home: HomeLayout,
        client: DaemonClient,
        group_id: &str,
        config: &Map<String, Value>,
        restoring: bool,
        version: ImRequestVersion,
    ) -> Result<(), String> {
        let (generation, previous) = self
            .begin_configured_start(&home, group_id, config, restoring, version)
            .await?;
        if let Some(previous) = previous {
            previous.shutdown().await;
        }
        if !self.is_generation_current(group_id, generation) {
            return Err("IM worker start was superseded by a newer request".into());
        }
        let platform = string(config, "platform");
        if platform == "telegram" {
            let (tasks, stopper) =
                telegram::start(home, client, group_id, config, self.ledger_events.clone()).await?;
            return self
                .install(group_id, generation, worker(tasks, stopper))
                .await;
        }
        if platform == "discord" {
            let (tasks, stopper) = discord::start(
                home,
                client,
                group_id,
                config,
                self.ledger_events.clone(),
                Arc::clone(&self.discord_deduper),
            )
            .await?;
            return self
                .install(group_id, generation, worker(tasks, stopper))
                .await;
        }
        if platform == "slack" {
            let tasks =
                slack::start(home, client, group_id, config, self.ledger_events.clone()).await?;
            return self
                .install(group_id, generation, worker(tasks, no_op_stopper()))
                .await;
        }
        if platform == "mattermost" {
            return mattermost::start_registered(self, home, client, group_id, config, generation)
                .await;
        }
        if platform == "feishu" {
            let tasks =
                feishu::start(home, client, group_id, config, self.ledger_events.clone()).await?;
            return self
                .install(group_id, generation, worker(tasks, no_op_stopper()))
                .await;
        }
        if platform == "wecom" {
            let generations = Arc::clone(&self.generations);
            let status_group = group_id.to_owned();
            let on_terminal_error = move |home: &HomeLayout, group_id: &str, error: &str| {
                let current = generations
                    .lock()
                    .expect("IM generation registry poisoned")
                    .get(&status_group)
                    .copied();
                if current == Some(generation) {
                    wecom::persist_terminal_error(home, group_id, error);
                }
            };
            let (tasks, sdk) = wecom::start(
                home,
                client,
                group_id,
                config,
                self.ledger_events.clone(),
                on_terminal_error,
            )
            .await?;
            let stopper: Stopper = Arc::new(move || sdk.shutdown());
            return self
                .install(group_id, generation, worker(tasks, stopper))
                .await;
        }
        if platform == "weixin" {
            let (tasks, sdk) =
                weixin::start(home, client, group_id, self.ledger_events.clone()).await?;
            let stopper: Stopper = Arc::new(move || sdk.shutdown());
            return self
                .install(group_id, generation, worker(tasks, stopper))
                .await;
        }
        if platform == "dingtalk" {
            let tasks =
                dingtalk::start(home, client, group_id, config, self.ledger_events.clone()).await?;
            return self
                .install(group_id, generation, worker(tasks, no_op_stopper()))
                .await;
        }
        Err(format!("Unsupported IM platform {platform}"))
    }

    async fn install(
        &self,
        group_id: &str,
        generation: u64,
        worker: WorkerHandles,
    ) -> Result<(), String> {
        let lifecycle_lock = self.lifecycle_lock(group_id);
        let lifecycle_guard = lifecycle_lock.lock().await;
        if !self.is_generation_current(group_id, generation) {
            drop(lifecycle_guard);
            worker.shutdown().await;
            return Err("IM worker start was superseded by a newer request".into());
        }
        let replaced = self
            .workers
            .lock()
            .expect("IM worker registry poisoned")
            .insert(group_id.to_owned(), worker);
        drop(lifecycle_guard);
        if let Some(replaced) = replaced {
            replaced.shutdown().await;
        }
        Ok(())
    }

    pub(crate) async fn stop(&self, group_id: &str) -> bool {
        self.stop_with_mode(group_id, None).await
    }

    pub(crate) async fn stop_legacy(&self, home: &HomeLayout, group_id: &str) -> bool {
        self.stop_with_mode(group_id, Some(home)).await
    }

    async fn stop_with_mode(&self, group_id: &str, home: Option<&HomeLayout>) -> bool {
        let lifecycle_lock = self.lifecycle_lock(group_id);
        let (was_starting, worker) = {
            let _lifecycle_guard = lifecycle_lock.lock().await;
            let remove = || {
                let was_starting = self
                    .generations
                    .lock()
                    .expect("IM generation registry poisoned")
                    .remove(group_id)
                    .is_some();
                let worker = self
                    .workers
                    .lock()
                    .expect("IM worker registry poisoned")
                    .remove(group_id);
                (was_starting, worker)
            };
            if let Some(home) = home {
                let checked = GroupStore::new(home.clone()).and_then(|store| {
                    cccc_core::im_state::read_with(&store, group_id, |current| {
                        // Check and remove under the config lock so an adapter switch cannot interleave.
                        if adapter_commits_start_state(current["config"]["platform"].as_str()) {
                            None
                        } else {
                            Some(remove())
                        }
                    })
                });
                match checked {
                    Ok(Some(removed)) => removed,
                    Ok(None) => return false,
                    // Preserve existing platforms' stop behavior when config cannot be read.
                    Err(_) => remove(),
                }
            } else {
                remove()
            }
        };
        let was_running = worker.is_some();
        if let Some(worker) = worker {
            worker.shutdown().await;
        }
        let had_weixin_login = self.weixin_logins.clear(group_id);
        was_starting || was_running || had_weixin_login
    }

    // The config lock already invalidated the old generation and committed the stopped state; do not close a newer worker.
    pub(crate) async fn stop_invalidated(&self, group_id: &str) {
        let lifecycle_lock = self.lifecycle_lock(group_id);
        let worker = {
            let _guard = lifecycle_lock.lock().await;
            if self
                .generations
                .lock()
                .expect("IM generation registry poisoned")
                .contains_key(group_id)
            {
                return;
            }
            self.weixin_logins.clear(group_id);
            self.workers
                .lock()
                .expect("IM worker registry poisoned")
                .remove(group_id)
        };
        if let Some(worker) = worker {
            worker.shutdown().await;
        }
    }

    async fn begin_configured_start(
        &self,
        home: &HomeLayout,
        group_id: &str,
        config: &Map<String, Value>,
        restoring: bool,
        version: ImRequestVersion,
    ) -> Result<(u64, Option<WorkerHandles>), String> {
        let lifecycle_lock = self.lifecycle_lock(group_id);
        let _guard = lifecycle_lock.lock().await;
        let guarded_source =
            adapter_commits_start_state(config.get("platform").and_then(Value::as_str));
        let checked = GroupStore::new(home.clone()).and_then(|store| {
            cccc_core::im_state::read_with(&store, group_id, |current| {
                let guarded = guarded_source
                    || adapter_commits_start_state(current["config"]["platform"].as_str());
                if guarded
                    && (current.get("config").and_then(Value::as_object) != Some(config)
                        || self.request_version(group_id) != version
                        || (restoring && current["enabled"] != true))
                {
                    return Err("IM worker start was superseded by a newer request".into());
                }
                // Use the save/stop config lock so invalidation cannot interleave with validation and generation allocation.
                Ok(self.begin_start_locked(group_id))
            })
        });
        match checked {
            Ok(result) => result,
            Err(error) if guarded_source => Err(error.to_string()),
            // Existing platforms do not require this read; preserve their storage failure behavior.
            Err(_) => Ok(self.begin_start_locked(group_id)),
        }
    }

    #[cfg(test)]
    async fn begin_start(&self, group_id: &str) -> (u64, Option<WorkerHandles>) {
        let lifecycle_lock = self.lifecycle_lock(group_id);
        let _lifecycle_guard = lifecycle_lock.lock().await;
        self.begin_start_locked(group_id)
    }

    fn begin_start_locked(&self, group_id: &str) -> (u64, Option<WorkerHandles>) {
        let generation = self
            .next_generation
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            + 1;
        self.generations
            .lock()
            .expect("IM generation registry poisoned")
            .insert(group_id.to_owned(), generation);
        let previous = self
            .workers
            .lock()
            .expect("IM worker registry poisoned")
            .remove(group_id);
        (generation, previous)
    }

    fn is_generation_current(&self, group_id: &str, generation: u64) -> bool {
        self.generations
            .lock()
            .expect("IM generation registry poisoned")
            .get(group_id)
            .copied()
            == Some(generation)
    }

    // Mattermost saves call this inside the existing configuration lock, before writing.
    pub(crate) fn invalidate_start(&self, group_id: &str) {
        let revision = self
            .next_generation
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            + 1;
        self.config_revisions
            .lock()
            .expect("IM configuration revision registry poisoned")
            .insert(group_id.to_owned(), revision);
        self.generations
            .lock()
            .expect("IM generation registry poisoned")
            .remove(group_id);
    }

    // Callers read and compare under the IM config lock; identical configs can belong to different requests.
    pub(crate) fn request_version(&self, group_id: &str) -> ImRequestVersion {
        let revision = self
            .config_revisions
            .lock()
            .expect("IM configuration revision registry poisoned")
            .get(group_id)
            .copied();
        let generation = self
            .generations
            .lock()
            .expect("IM generation registry poisoned")
            .get(group_id)
            .copied();
        (revision, generation)
    }

    fn lifecycle_lock(&self, group_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.lifecycle_locks
            .lock()
            .expect("IM lifecycle lock registry poisoned")
            .entry(group_id.to_owned())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }

    pub(crate) async fn shutdown(&self) {
        let restore_tasks = {
            let mut tasks = self
                .restore_tasks
                .lock()
                .expect("IM restore task registry poisoned");
            std::mem::take(&mut *tasks)
        };
        for task in &restore_tasks {
            task.abort();
        }
        for task in restore_tasks {
            let _ = task.await;
        }
        let workers = {
            let mut workers = self.workers.lock().expect("IM worker registry poisoned");
            workers
                .drain()
                .map(|(_, worker)| worker)
                .collect::<Vec<_>>()
        };
        futures_util::future::join_all(workers.into_iter().map(WorkerHandles::shutdown)).await;
        self.restoring
            .lock()
            .expect("IM restore registry poisoned")
            .clear();
        self.generations
            .lock()
            .expect("IM generation registry poisoned")
            .clear();
        self.weixin_logins.clear_all();
        self.config_revisions
            .lock()
            .expect("IM configuration revision registry poisoned")
            .clear();
    }

    pub(crate) async fn stop_missing(&self, active_groups: &HashSet<String>) -> usize {
        // Revisions also exist for saved configurations without a running worker.
        self.config_revisions
            .lock()
            .expect("IM configuration revision registry poisoned")
            .retain(|group_id, _| active_groups.contains(group_id));
        let mut stale = self
            .workers
            .lock()
            .expect("IM worker registry poisoned")
            .keys()
            .filter(|group_id| !active_groups.contains(*group_id))
            .cloned()
            .collect::<HashSet<_>>();
        stale.extend(
            self.weixin_logins
                .group_ids()
                .into_iter()
                .filter(|group_id| !active_groups.contains(group_id)),
        );
        let mut stopped = 0;
        for group_id in stale {
            stopped += usize::from(self.stop(&group_id).await);
        }
        stopped
    }

    pub(crate) fn is_running(&self, group_id: &str) -> bool {
        if self
            .restoring
            .lock()
            .expect("IM restore registry poisoned")
            .contains(group_id)
        {
            return true;
        }
        let mut workers = self.workers.lock().expect("IM worker registry poisoned");
        let finished = workers
            .get(group_id)
            .is_some_and(WorkerHandles::is_finished);
        if finished {
            workers.remove(group_id);
            self.generations
                .lock()
                .expect("IM generation registry poisoned")
                .remove(group_id);
            return false;
        }
        workers.contains_key(group_id)
    }
}

fn persist_restore_result(
    home: HomeLayout,
    group_id: &str,
    result: &Result<(), String>,
) -> std::io::Result<()> {
    // Preserve the restore path's Store initialization failure handling; only guard the new adapter's state ownership.
    let Ok(store) = GroupStore::new(home) else {
        return Ok(());
    };
    cccc_core::im_state::update(&store, group_id, |value| {
        if adapter_commits_start_state(value["config"]["platform"].as_str()) {
            return Ok(());
        }
        if !value.is_object() {
            *value = json!({});
        }
        let state = value.as_object_mut().expect("IM state initialized");
        state.insert("running".into(), Value::Bool(result.is_ok()));
        state.insert("adapter_available".into(), Value::Bool(result.is_ok()));
        state.insert(
            "pid".into(),
            if result.is_ok() {
                json!(std::process::id())
            } else {
                Value::Null
            },
        );
        state.insert(
            "last_error".into(),
            result
                .as_ref()
                .err()
                .map_or(Value::Null, |error| json!(error)),
        );
        state.insert("updated_at".into(), json!(cccc_contracts::utc_now()));
        Ok(())
    })
}

fn restore_candidates(home: &HomeLayout) -> Vec<(String, Map<String, Value>)> {
    let Ok(store) = GroupStore::new(home.clone()) else {
        return Vec::new();
    };
    store
        .list()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|meta| {
            let state = cccc_core::im_state::load(&store, &meta.group_id).ok()?;
            if !state["enabled"].as_bool().unwrap_or(false) {
                return None;
            }
            Some((meta.group_id, state.get("config")?.as_object()?.clone()))
        })
        .collect()
}

fn restore_config(
    home: &HomeLayout,
    group_id: &str,
    registry: &ImWorkerRegistry,
) -> Option<(Map<String, Value>, ImRequestVersion)> {
    let store = GroupStore::new(home.clone()).ok()?;
    cccc_core::im_state::read_with(&store, group_id, |state| {
        if !state["enabled"].as_bool().unwrap_or(false) {
            return None;
        }
        Some((
            state.get("config")?.as_object()?.clone(),
            registry.request_version(group_id),
        ))
    })
    .ok()?
}

fn worker(tasks: Vec<JoinHandle<()>>, stopper: Stopper) -> WorkerHandles {
    WorkerHandles::new(tasks, stopper)
}

pub(super) fn spawn_outbound<S, F, Fut>(
    home: HomeLayout,
    group_id: String,
    platform: &'static str,
    ledger_events: crate::ledger_event_hub::LedgerEventHub,
    sender: S,
    send: F,
) -> JoinHandle<()>
where
    S: Send + Sync + 'static,
    F: Fn(Arc<S>, Vec<AuthorizedChat>, Event) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    spawn_outbound_matching(
        home,
        group_id,
        platform,
        ledger_events,
        sender,
        is_outbound,
        send,
    )
}

pub(super) fn spawn_outbound_matching<S, P, F, Fut>(
    home: HomeLayout,
    group_id: String,
    platform: &'static str,
    ledger_events: crate::ledger_event_hub::LedgerEventHub,
    sender: S,
    matches: P,
    send: F,
) -> JoinHandle<()>
where
    S: Send + Sync + 'static,
    P: Fn(&Event) -> bool + Send + Sync + 'static,
    F: Fn(Arc<S>, Vec<AuthorizedChat>, Event) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    let sender = Arc::new(sender);
    tokio::spawn(async move {
        let Ok((mut receiver, cursor)) = ledger_events.subscribe_group_with_cursor(&group_id)
        else {
            return;
        };
        let mut delivery = OutboundDeliveryState {
            seen: HashSet::new(),
            cursor,
        };
        loop {
            match receiver.recv().await {
                Ok(event) => {
                    deliver_outbound(
                        OutboundScope {
                            home: &home,
                            group_id: &group_id,
                            platform,
                        },
                        &sender,
                        &matches,
                        &send,
                        &mut delivery,
                        event,
                    )
                    .await;
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    let Some(mut replay_cursor) = delivery.cursor.clone() else {
                        continue;
                    };
                    loop {
                        let page = ledger_events
                            .replay_after(&group_id, &replay_cursor, 2048)
                            .unwrap_or_default();
                        let page_len = page.len();
                        for event in page {
                            replay_cursor.clone_from(&event.id);
                            deliver_outbound(
                                OutboundScope {
                                    home: &home,
                                    group_id: &group_id,
                                    platform,
                                },
                                &sender,
                                &matches,
                                &send,
                                &mut delivery,
                                event,
                            )
                            .await;
                        }
                        if page_len < 2048 {
                            break;
                        }
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    })
}

struct OutboundDeliveryState {
    seen: HashSet<String>,
    cursor: Option<String>,
}

#[derive(Clone, Copy)]
struct OutboundScope<'a> {
    home: &'a HomeLayout,
    group_id: &'a str,
    platform: &'a str,
}

async fn deliver_outbound<S, P, F, Fut>(
    scope: OutboundScope<'_>,
    sender: &Arc<S>,
    matches: &P,
    send: &F,
    state: &mut OutboundDeliveryState,
    event: Event,
) where
    S: Send + Sync + 'static,
    P: Fn(&Event) -> bool + Send + Sync + 'static,
    F: Fn(Arc<S>, Vec<AuthorizedChat>, Event) -> Fut + Send + Sync + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    if !state.seen.insert(event.id.clone()) {
        return;
    }
    state.cursor.replace(event.id.clone());
    if !matches(&event) {
        return;
    }
    if !event_visible_to_im(&event) {
        return;
    }
    if state.seen.len() > 8192 {
        state.seen.clear();
        state.seen.insert(event.id.clone());
    }
    let home = scope.home.clone();
    let group_id = scope.group_id.to_owned();
    let platform = scope.platform.to_owned();
    let chats = tokio::task::spawn_blocking(move || authorized_chats(&home, &group_id, &platform))
        .await
        .unwrap_or_default();
    let targets = delivery_targets(chats, &event);
    send(Arc::clone(sender), targets, event).await;
}

fn delivery_targets(chats: Vec<AuthorizedChat>, event: &Event) -> Vec<AuthorizedChat> {
    let cross_group_record = is_cross_group_source_record(event);
    chats
        .into_iter()
        .filter(|chat| match chat.relay {
            RelayMode::All => true,
            RelayMode::Mentions => !cross_group_record && event_is_user_facing(event),
            RelayMode::ToUserOnly => !cross_group_record && event_addresses_user(event),
        })
        .collect()
}

/// A Group's own record of a message it sent to another Group, locally or over
/// Connect. Its `to` names the local user only so the Web shows what left; the
/// message is addressed to the other Group, so it is not user-facing and only
/// `all` relays it.
fn is_cross_group_source_record(event: &Event) -> bool {
    event.kind == "chat.message"
        && event
            .data
            .get("dst_group_id")
            .and_then(Value::as_str)
            .is_some_and(|group| !group.trim().is_empty())
}

/// Strictly addressed to the user: `to` contains user/@user/@all. Unlike
/// `event_is_user_facing`, a message with no `to` does NOT qualify — it was
/// addressed to nobody in particular.
fn event_addresses_user(event: &Event) -> bool {
    event
        .data
        .get("to")
        .and_then(Value::as_array)
        .is_some_and(|targets| {
            targets
                .iter()
                .any(|target| matches!(target.as_str(), Some("user" | "@user" | "@all")))
        })
}

pub(super) fn is_outbound(event: &Event) -> bool {
    matches!(event.kind.as_str(), "chat.message" | "system.notify")
        && event.by != "user"
        && !event.by.starts_with("im:")
        && event.data.get("transport").and_then(Value::as_str) != Some("im")
}

pub(super) fn is_outbound_or_stream(event: &Event) -> bool {
    matches!(
        event.kind.as_str(),
        "chat.message" | "chat.stream" | "system.notify"
    ) && event.by != "user"
        && !event.by.starts_with("im:")
        && event.data.get("transport").and_then(Value::as_str) != Some("im")
}

fn completes_processing(event: &Event) -> bool {
    event.kind == "chat.message"
        && !is_cross_group_source_record(event)
        && event_is_user_facing(event)
}

pub(super) fn processing_reply_to(event: &Event) -> Option<&str> {
    event
        .data
        .get("reply_to")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

fn event_is_user_facing(event: &Event) -> bool {
    event
        .data
        .get("to")
        .and_then(Value::as_array)
        .is_none_or(|targets| {
            targets.is_empty()
                || targets
                    .iter()
                    .any(|target| matches!(target.as_str(), Some("user" | "@user" | "@all")))
        })
}

fn event_visible_to_im(event: &Event) -> bool {
    if event.kind != "system.notify" {
        return true;
    }
    if event.data.get("im_visibility").and_then(Value::as_str) != Some("public") {
        return false;
    }
    if ["target_actor_id", "actor_id"].into_iter().any(|key| {
        event
            .data
            .get(key)
            .and_then(Value::as_str)
            .is_some_and(|value| !value.trim().is_empty())
    }) {
        return false;
    }
    event_is_user_facing(event)
}

/// Writes liveness fields into the group's IM bridge status (`im_status`).
/// Failures are swallowed: the bridge must never fail because its own
/// telemetry cannot be persisted.
pub(super) fn bridge_status_update(home: &HomeLayout, group_id: &str, fields: Map<String, Value>) {
    let Ok(store) = GroupStore::new(home.clone()) else {
        return;
    };
    let _ = cccc_core::im_state::update(&store, group_id, |state| {
        if !state.is_object() {
            *state = json!({});
        }
        let object = state.as_object_mut().expect("IM state initialized");
        for (key, value) in fields {
            object.insert(key, value);
        }
        object.insert("updated_at".into(), json!(cccc_contracts::utc_now()));
        Ok(())
    });
}

/// Appends one structured line to the group's `im_bridge.log`.
pub(super) fn bridge_log_line(
    home: &HomeLayout,
    group_id: &str,
    platform: &str,
    level: &str,
    message: &str,
    fields: Map<String, Value>,
) {
    let mut line = Map::new();
    line.insert("ts".into(), json!(cccc_contracts::utc_now()));
    line.insert("level".into(), json!(level));
    line.insert("platform".into(), json!(platform));
    line.insert("group_id".into(), json!(group_id));
    line.insert("message".into(), json!(message));
    line.extend(fields);
    if let Err(error) = bridge_log::append(home, group_id, &Value::Object(line).to_string()) {
        tracing::warn!(%error, "failed to write the IM bridge log");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cccc_core::ledger;

    #[test]
    fn only_final_chat_messages_complete_processing_feedback() {
        for kind in ["chat.stream", "system.notify"] {
            let event = Event::new(kind, "group");
            assert!(!completes_processing(&event), "kind={kind}");
        }
        assert!(completes_processing(&Event::new("chat.message", "group")));

        let mut peer_message = Event::new("chat.message", "group");
        peer_message.data.insert("to".into(), json!(["@foreman"]));
        assert!(!completes_processing(&peer_message));
    }

    #[test]
    fn processing_reply_to_ignores_missing_and_blank_ids() {
        let mut event = Event::new("chat.message", "group");
        assert_eq!(processing_reply_to(&event), None);
        event.data.insert("reply_to".into(), json!("  "));
        assert_eq!(processing_reply_to(&event), None);
        event.data.insert("reply_to".into(), json!(" event-1 "));
        assert_eq!(processing_reply_to(&event), Some("event-1"));
    }
    use std::sync::atomic::{AtomicBool, Ordering};

    #[tokio::test]
    async fn reaper_retires_login_attempt_without_network_worker() {
        let temp = tempfile::tempdir().expect("tempdir");
        let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
        let registry = ImWorkerRegistry::new(crate::ledger_event_hub::LedgerEventHub::new(home));
        registry.weixin_logins.insert_test_attempt("g_missing");

        assert_eq!(registry.stop_missing(&HashSet::new()).await, 1);
        assert!(!registry.weixin_logins.contains("g_missing"));
    }

    #[tokio::test]
    async fn stop_invalidates_a_pending_start_before_late_install() {
        let temp = tempfile::tempdir().expect("tempdir");
        let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
        let registry = ImWorkerRegistry::new(crate::ledger_event_hub::LedgerEventHub::new(home));
        let (generation, previous) = registry.begin_start("g_pending").await;
        assert!(previous.is_none());

        assert!(registry.stop("g_pending").await);
        let stopped = Arc::new(AtomicBool::new(false));
        let stopped_by_worker = Arc::clone(&stopped);
        let stopper: Stopper = Arc::new(move || {
            stopped_by_worker.store(true, Ordering::SeqCst);
        });
        let result = registry
            .install("g_pending", generation, worker(Vec::new(), stopper))
            .await;

        assert_eq!(
            result.expect_err("late worker must be rejected"),
            "IM worker start was superseded by a newer request"
        );
        assert!(stopped.load(Ordering::SeqCst));
        assert!(!registry.is_running("g_pending"));
    }

    #[tokio::test]
    async fn legacy_restore_completion_respects_mattermost_state_ownership() {
        for platform in ["mattermost", "slack"] {
            for result in [Ok(()), Err("old restore failure".to_owned())] {
                let temp = tempfile::tempdir().expect("tempdir");
                let home = HomeLayout::from_path(temp.path()).expect("home");
                let store = GroupStore::new(home.clone()).expect("store");
                let group = store.create("Restore handoff", "").expect("group").group_id;
                let registry = ImWorkerRegistry::new(crate::ledger_event_hub::LedgerEventHub::new(
                    home.clone(),
                ));
                let (generation, _) = registry.begin_start(&group).await;
                let (release, released) = tokio::sync::oneshot::channel();
                let old_home = home.clone();
                let old_group = group.clone();
                let succeeded = result.is_ok();
                let old = tokio::spawn(async move {
                    released.await.expect("release");
                    persist_restore_result(old_home, &old_group, &result)
                });
                cccc_core::im_state::update(&store, &group, |state| {
                    if platform == "mattermost" {
                        registry.invalidate_start(&group);
                    }
                    *state = json!({
                        "config":{"platform":platform,"bot_token":"test-token"},
                        "enabled":false,"running":false,"pid":null,
                        "adapter_available":false,"last_error":"new diagnostic"
                    });
                    Ok(())
                })
                .expect("save");
                if platform == "mattermost" {
                    assert!(!registry.is_generation_current(&group, generation));
                    let stopped = Arc::new(std::sync::atomic::AtomicBool::new(false));
                    let flag = stopped.clone();
                    let stopper: Stopper = Arc::new(move || {
                        flag.store(true, std::sync::atomic::Ordering::SeqCst);
                    });
                    assert!(
                        registry
                            .install(&group, generation, worker(Vec::new(), stopper))
                            .await
                            .is_err()
                    );
                    assert!(stopped.load(std::sync::atomic::Ordering::SeqCst));
                }
                let before = cccc_core::im_state::load(&store, &group).expect("before");
                release.send(()).expect("release result");
                old.await.expect("old task").expect("persist");
                let after = cccc_core::im_state::load(&store, &group).expect("after");
                if platform == "mattermost" {
                    assert_eq!(after, before);
                } else {
                    assert_eq!(after["config"], before["config"]);
                    assert_eq!(after["enabled"], false, "restore must not change enabled");
                    assert_eq!(after["running"], succeeded);
                    assert_eq!(after["adapter_available"], succeeded);
                    assert_eq!(
                        after["pid"],
                        if succeeded {
                            json!(std::process::id())
                        } else {
                            Value::Null
                        }
                    );
                    assert_eq!(
                        after["last_error"],
                        if succeeded {
                            Value::Null
                        } else {
                            json!("old restore failure")
                        }
                    );
                }
                assert!(!registry.is_running(&group));
                registry.shutdown().await;
            }
        }
    }

    #[test]
    fn actor_targeted_system_notifications_never_escape_to_im() {
        let mut actor_notice = Event::new("system.notify", "g_test");
        actor_notice.by = "system".into();
        actor_notice.data = json!({
            "actor_id":"peer-1",
            "to":["peer-1"],
            "im_visibility":"public",
            "text":"You have an unread collaboration message."
        })
        .as_object()
        .cloned()
        .expect("data");
        assert!(!event_visible_to_im(&actor_notice));

        let mut direct_notice = Event::new("system.notify", "g_test");
        direct_notice
            .data
            .insert("im_visibility".into(), json!("public"));
        direct_notice
            .data
            .insert("target_actor_id".into(), json!("foreman"));
        assert!(!event_visible_to_im(&direct_notice));

        let implicit = Event::new("system.notify", "g_test");
        assert!(!event_visible_to_im(&implicit));

        let mut broadcast = Event::new("system.notify", "g_test");
        broadcast
            .data
            .insert("im_visibility".into(), json!("public"));
        broadcast.data.insert("to".into(), json!(["@all"]));
        assert!(event_visible_to_im(&broadcast));
    }

    #[test]
    fn bridge_telemetry_persists_status_fields_and_log_lines() {
        let temp = tempfile::tempdir().expect("tempdir");
        let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
        let store = GroupStore::new(home.clone()).expect("store");
        let group = store.create("telemetry", "").expect("group");

        bridge_status_update(
            &home,
            &group.group_id,
            Map::from_iter([
                ("last_api_ok_at".into(), json!("t1")),
                ("queued_count".into(), json!(3)),
            ]),
        );
        let state = cccc_core::im_state::load(&store, &group.group_id).expect("state");
        assert_eq!(state["last_api_ok_at"], json!("t1"));
        assert_eq!(state["queued_count"], json!(3));
        assert!(state["updated_at"].as_str().is_some_and(|v| !v.is_empty()));

        bridge_log_line(
            &home,
            &group.group_id,
            "telegram",
            "WARN",
            "outbound send failed",
            Map::from_iter([("error".into(), json!("boom"))]),
        );
        let dir = store.state_dir(&group.group_id).expect("dir");
        let log = std::fs::read_to_string(dir.join("im_bridge.log")).expect("log");
        let line: Value = serde_json::from_str(log.trim()).expect("json line");
        assert_eq!(line["message"], json!("outbound send failed"));
        assert_eq!(line["error"], json!("boom"));
        assert_eq!(line["platform"], json!("telegram"));
        assert_eq!(line["level"], json!("WARN"));
        assert_eq!(line["group_id"], json!(group.group_id));
    }

    #[test]
    fn cross_group_source_records_reach_only_relay_all_chats() {
        let targets = || {
            ["all", "mentions", "only"]
                .into_iter()
                .zip([RelayMode::All, RelayMode::Mentions, RelayMode::ToUserOnly])
                .map(|(chat_id, relay)| AuthorizedChat {
                    chat_id: chat_id.into(),
                    thread_id: String::new(),
                    verbose: false,
                    relay,
                })
                .collect::<Vec<_>>()
        };
        let delivered = |event: &Event| {
            assert!(event_visible_to_im(event));
            delivery_targets(targets(), event)
                .into_iter()
                .map(|chat| chat.chat_id)
                .collect::<Vec<_>>()
        };

        // The source Group's record of a message sent to another Group names the
        // local user, but it is addressed elsewhere: only `all` relays it, and it
        // does not finish the processing feedback of a chat that receives it.
        let mut local = Event::new("chat.message", "g_test");
        local.data.insert("to".into(), json!(["user"]));
        local.data.insert("dst_group_id".into(), json!("g_other"));
        local.data.insert("dst_to".into(), json!(["@foreman"]));
        assert_eq!(delivered(&local), vec!["all"]);
        assert!(!completes_processing(&local));
        let mut connect = local.clone();
        connect
            .data
            .insert("dst_instance_id".into(), json!("i_remote"));
        assert_eq!(delivered(&connect), vec!["all"]);
        assert!(!completes_processing(&connect));

        // The copy delivered into the destination Group carries no dst_group_id,
        // and an ordinary reply to the user is unaffected.
        let mut arrived = Event::new("chat.message", "g_test");
        arrived.data.insert("to".into(), json!(["user"]));
        arrived.data.insert("src_group_id".into(), json!("g_other"));
        assert_eq!(delivered(&arrived), vec!["all", "mentions", "only"]);
        assert!(completes_processing(&arrived));
        let mut reply = Event::new("chat.message", "g_test");
        reply.data.insert("to".into(), json!(["user"]));
        assert_eq!(delivered(&reply), vec!["all", "mentions", "only"]);
        assert!(completes_processing(&reply));
    }

    #[tokio::test]
    async fn outbound_subscription_replays_broadcast_lag_without_polling_gaps() {
        let temp = tempfile::tempdir().expect("tempdir");
        let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
        let store = GroupStore::new(home.clone()).expect("store");
        let group = store.create("IM events", "").expect("group");
        let path = store.ledger_path(&group.group_id).expect("ledger");
        ledger::append(&path, &Event::new("group.create", &group.group_id)).expect("cursor");
        let hub = crate::ledger_event_hub::LedgerEventHub::new(home.clone());
        let (sent, mut received) = tokio::sync::mpsc::unbounded_channel();
        let task = spawn_outbound(
            home,
            group.group_id.clone(),
            "telegram",
            hub,
            (),
            move |_, _, event| {
                let sent = sent.clone();
                async move {
                    sent.send(event.id).ok();
                }
            },
        );
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        for index in 0..1_100 {
            let mut event = Event::new("chat.message", &group.group_id);
            event.by = "foreman".into();
            event.data.insert("text".into(), json!(index.to_string()));
            ledger::append(&path, &event).expect("append");
        }
        let mut ids = HashSet::new();
        tokio::time::timeout(std::time::Duration::from_secs(10), async {
            while ids.len() < 1_100 {
                ids.insert(received.recv().await.expect("outbound event"));
            }
        })
        .await
        .expect("event-driven outbound timeout");
        task.abort();
        assert_eq!(ids.len(), 1_100);
    }

    #[test]
    fn authorization_parser_accepts_configured_chat_ids_across_platforms() {
        let value = json!([
            {"platform":"dingtalk","chat_id":"cid-1"},
            {"platform":"telegram","chat_id":"chat-2"}
        ]);
        let mut ids = HashSet::new();
        collect_chat_ids(Some(&value), &mut ids);
        assert_eq!(
            ids,
            HashSet::from(["cid-1".to_owned(), "chat-2".to_owned()])
        );
    }

    #[tokio::test]
    async fn subscribe_creates_pending_request_without_authorizing_chat() {
        let temp = tempfile::tempdir().expect("tempdir");
        let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
        home.initialize().expect("initialize");
        let store = GroupStore::new(home.clone()).expect("store");
        let group = store.create("test", "").expect("group");
        assert!(matches!(
            inbound_decision(&home, &group.group_id, "telegram", "chat-1", "/subscribe").await,
            InboundDecision::Reply(_)
        ));
        let InboundDecision::Reply(body) =
            inbound_decision(&home, &group.group_id, "telegram", "chat-2", "hello").await
        else {
            panic!("unauthorized plain text must receive binding guidance");
        };
        assert!(body.contains("not authorized"));
        assert!(body.contains("CCCC group \"test\""));
        assert!(!body.contains(&group.group_id));
        assert!(body.contains("direct messages work as plain text"));
        let state = cccc_core::im_state::load(&store, &group.group_id).expect("state");
        let pending = state["pending"].as_array().expect("pending");
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0]["chat_id"], "chat-1");
        assert_eq!(pending[0]["platform"], "telegram");
    }
}
