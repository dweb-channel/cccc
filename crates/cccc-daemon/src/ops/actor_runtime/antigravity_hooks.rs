use crate::{dispatch::OpError, session_owner::runtime::SessionStatus};
use cccc_contracts::{Actor, ActorRuntime};
use cccc_core::{GroupDoc, HomeLayout, antigravity_hook};
use std::{collections::BTreeMap, path::Path};

pub(super) fn prepare(
    home: &HomeLayout,
    group: &GroupDoc,
    actor: &Actor,
    cwd: &Path,
    env: &mut BTreeMap<String, String>,
) -> Result<Option<String>, OpError> {
    if actor.runtime != ActorRuntime::Antigravity {
        return Ok(None);
    }
    env.remove(antigravity_hook::ENV_STATE_FILE);
    env.remove(antigravity_hook::ENV_LAUNCH_ID);
    if !cccc_core::privacy::prepare_antigravity(home, cwd, env).map_err(OpError::io)? {
        return Ok(None);
    }
    let launch_id = uuid::Uuid::new_v4().simple().to_string();
    let path = antigravity_hook::state_file_path(home, &group.group_id, &actor.id, &launch_id);
    env.insert(
        antigravity_hook::ENV_STATE_FILE.into(),
        path.to_string_lossy().into_owned(),
    );
    env.insert(antigravity_hook::ENV_LAUNCH_ID.into(), launch_id.clone());
    Ok(Some(launch_id))
}

pub(super) fn record(
    home: &HomeLayout,
    group: &GroupDoc,
    actor: &Actor,
    launch: Option<String>,
    status: &SessionStatus,
) {
    if let Some(launch_id) = launch
        && let Err(error) = antigravity_hook::record_launch(
            home,
            &group.group_id,
            &actor.id,
            &launch_id,
            status.pid,
            &status.started_at,
        )
    {
        tracing::warn!(%error, group_id=%group.group_id, actor_id=%actor.id,
            "failed to record Antigravity hook launch binding");
    }
}
