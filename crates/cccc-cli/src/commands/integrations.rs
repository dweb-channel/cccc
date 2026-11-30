use anyhow::{Context, Result};
use cccc_client::DaemonClient;
use cccc_core::HomeLayout;
use cccc_core::access_tokens::AccessTokenStore;
use reqwest::Method;
use serde_json::{Value, json};

use crate::args::{ImAction, ImArgs, ImSetArgs, PromptArgs};
use crate::commands::common::{call, group, print};

pub async fn prompt(client: &DaemonClient, home: &HomeLayout, args: PromptArgs) -> Result<()> {
    let actor_id = match (args.actor_id, args.legacy_actor_id) {
        (Some(actor_id), None) | (None, Some(actor_id)) if !actor_id.trim().is_empty() => actor_id,
        (Some(_), Some(_)) => anyhow::bail!("pass the agent ID once, preferably with --actor-id"),
        _ => anyhow::bail!("--actor-id is required"),
    };
    print(
        call(
            client,
            "actor_prompt",
            json!({"group_id":group(home,args.group_id)?,"actor_id":actor_id}),
        )
        .await?,
    )
}

pub async fn im(
    client: &DaemonClient,
    home: &HomeLayout,
    endpoint: &str,
    args: ImArgs,
) -> Result<()> {
    if let ImAction::Logs {
        group_id,
        lines,
        follow,
    } = args.action
    {
        return im_logs(client, home, group_id, lines, follow).await;
    }
    let (method, path, value) = match args.action {
        ImAction::Set(args) => {
            let ImSetArgs {
                platform,
                group_id,
                token_env,
                bot_token_env,
                app_token_env,
                app_key_env,
                app_secret_env,
                domain,
                mattermost_url,
                robot_code_env,
                robot_code,
                wecom_bot_id,
                wecom_secret,
                weixin_account_id,
                token,
            } = *args;
            (
                Method::POST,
                "/api/im/set",
                json!({
                    "group_id":group(home,group_id)?,"platform":platform,"token_env":token_env,
                    "bot_token_env":bot_token_env,"app_token_env":app_token_env,
                    "app_key_env":app_key_env,"app_secret_env":app_secret_env,"domain":domain,
                    "mattermost_url":mattermost_url,
                    "robot_code_env":robot_code_env,"robot_code":robot_code,"wecom_bot_id":wecom_bot_id,
                    "wecom_secret":wecom_secret,"weixin_account_id":weixin_account_id,"token":token
                }),
            )
        }
        ImAction::Unset { group_id } => {
            (Method::POST, "/api/im/unset", group_value(home, group_id)?)
        }
        ImAction::Config { group_id } => {
            (Method::GET, "/api/im/config", group_value(home, group_id)?)
        }
        ImAction::Start { group_id } => {
            (Method::POST, "/api/im/start", group_value(home, group_id)?)
        }
        ImAction::Stop { group_id } => (Method::POST, "/api/im/stop", group_value(home, group_id)?),
        ImAction::Status { group_id } => {
            (Method::GET, "/api/im/status", group_value(home, group_id)?)
        }
        ImAction::Bind { key, group_id } => (
            Method::POST,
            "/api/im/bind",
            json!({"group_id":group(home,group_id)?,"key":key}),
        ),
        ImAction::Pending { group_id } => {
            (Method::GET, "/api/im/pending", group_value(home, group_id)?)
        }
        ImAction::Authorized { group_id } => (
            Method::GET,
            "/api/im/authorized",
            group_value(home, group_id)?,
        ),
        ImAction::Reject { key, group_id } => (
            Method::POST,
            "/api/im/pending/reject",
            json!({"group_id":group(home,group_id)?,"key":key}),
        ),
        ImAction::Revoke {
            chat_id,
            thread_id,
            group_id,
        } => (
            Method::POST,
            "/api/im/revoke",
            json!({"group_id":group(home,group_id)?,"chat_id":chat_id,"thread_id":thread_id}),
        ),
        ImAction::Logs { .. } => unreachable!("logs handled above"),
    };
    println!(
        "{}",
        serde_json::to_string_pretty(&web_call(home, endpoint, method, path, value).await?)?
    );
    Ok(())
}

async fn im_logs(
    client: &DaemonClient,
    home: &HomeLayout,
    group_id: Option<String>,
    lines: usize,
    follow: bool,
) -> Result<()> {
    let group_id = group(home, group_id)?;
    let read = || {
        call(
            client,
            "debug_tail_logs",
            json!({"component":"im","group_id":group_id,"lines":lines,"by":"user"}),
        )
    };
    if !follow {
        return print(read().await?);
    }
    let mut previous = Vec::<String>::new();
    loop {
        let response = read().await?;
        if !response.ok {
            return print(response);
        }
        let current = response.result["lines"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect::<Vec<_>>();
        let overlap = (0..=previous.len().min(current.len()))
            .rev()
            .find(|size| previous[previous.len() - size..] == current[..*size])
            .unwrap_or(0);
        for line in &current[overlap..] {
            println!("{line}");
        }
        previous = current;
        tokio::select! {
            result=tokio::signal::ctrl_c()=>{ result?; return Ok(()); }
            ()=tokio::time::sleep(std::time::Duration::from_secs(1))=>{}
        }
    }
}

async fn web_call(
    home: &HomeLayout,
    endpoint: &str,
    method: Method,
    path: &str,
    value: Value,
) -> Result<Value> {
    let mut builder = reqwest::Client::builder().redirect(reqwest::redirect::Policy::none());
    if reqwest::Url::parse(endpoint)
        .is_ok_and(|url| cccc_core::local_network::is_loopback_url(&url))
    {
        builder = builder.no_proxy();
    }
    let client = builder.build()?;
    let mut request = client.request(method.clone(), format!("{endpoint}{path}"));
    if let Some(token) = AccessTokenStore::new(home.clone())?
        .list()?
        .into_iter()
        .find(|token| token.is_admin)
    {
        request = request.bearer_auth(token.token);
    }
    request = if uses_query(&method, path) {
        request.query(&value)
    } else {
        request.json(&value)
    };
    let response = request
        .send()
        .await
        .with_context(|| format!("CCCC Web is not reachable at {endpoint}; run `cccc` first"))?;
    let status = response.status();
    let body: Value = response
        .json()
        .await
        .context("invalid response from CCCC Web")?;
    if status.is_success() && body.get("ok").and_then(Value::as_bool) == Some(true) {
        return Ok(body.get("result").cloned().unwrap_or(Value::Null));
    }
    let message = body
        .pointer("/error/message")
        .and_then(Value::as_str)
        .unwrap_or("CCCC Web rejected the operation");
    anyhow::bail!("{message} ({status})")
}

fn uses_query(method: &Method, path: &str) -> bool {
    *method == Method::GET || matches!(path, "/api/im/revoke" | "/api/im/verbose")
}

fn group_value(home: &HomeLayout, group_id: Option<String>) -> Result<Value> {
    Ok(json!({"group_id":group(home,group_id)?}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn revoke_and_get_requests_use_query_parameters() {
        assert!(uses_query(&Method::GET, "/api/im/status"));
        assert!(uses_query(&Method::POST, "/api/im/revoke"));
        assert!(!uses_query(&Method::POST, "/api/im/start"));
    }
}
