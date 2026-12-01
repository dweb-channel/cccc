use super::*;
use cccc_runtime::{background_command, capture_command_blocking};

fn api(endpoint: &str, fields: &[String]) -> Result<Value> {
    let mut command = background_command("gh");
    command
        .args([
            "api",
            "--hostname",
            "github.com",
            "--method",
            "GET",
            endpoint,
        ])
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1");
    for field in fields {
        command.args(["-f", field]);
    }
    let response = capture_command_blocking(&mut command, None, TIMEOUT, RESPONSE_LIMIT)
        .map_err(|_| Error::Provider("Could not run gh. Check the local GitHub CLI and login."))?;
    if !response.status.success() {
        return Err(Error::Provider(
            "GitHub read failed. Check gh login and repository access.",
        ));
    }
    if response.stdout_truncated {
        return Err(Error::Provider("GitHub response is too large"));
    }
    serde_json::from_slice(&response.stdout).map_err(|_| Error::Provider("Invalid GitHub response"))
}

pub(super) fn list(repo: &str, query: &str, cursor: Option<&str>) -> Result<Page> {
    let page = number_cursor(cursor, 1)?;
    let term = query.replace(['"', '\\'], " ");
    let mut q = format!("repo:{repo} is:issue");
    if !term.trim().is_empty() {
        q.push_str(&format!(" in:title \"{}\"", term.trim()));
    }
    let result = api(
        "search/issues",
        &[
            format!("q={q}"),
            format!("per_page={PAGE_SIZE}"),
            format!("page={page}"),
            "sort=updated".into(),
            "order=desc".into(),
        ],
    )?;
    let items = result["items"]
        .as_array()
        .ok_or(Error::Provider("Missing GitHub issue list"))?;
    let issues = items
        .iter()
        .filter(|item| item.get("pull_request").is_none())
        .map(|v| issue(repo, v))
        .collect::<Result<Vec<_>>>()?;
    let more = (page as u64) * (PAGE_SIZE as u64)
        < result["total_count"].as_u64().unwrap_or_default().min(1000);
    Ok(Page {
        issues,
        next_cursor: more.then(|| (page + 1).to_string()),
    })
}

pub(super) fn get(repo: &str, key: &str) -> Result<TrackerIssue> {
    issue(repo, &api(&format!("repos/{repo}/issues/{key}"), &[])?)
}

fn issue(repo: &str, value: &Value) -> Result<TrackerIssue> {
    // A transferred issue can retain its number. gh may follow GitHub's redirect.
    let repository_url = format!("https://api.github.com/repos/{repo}");
    if !value["repository_url"]
        .as_str()
        .is_some_and(|url| url.eq_ignore_ascii_case(&repository_url))
    {
        return Err(Error::Provider(
            "GitHub returned an issue from a different repository",
        ));
    }
    if value.get("pull_request").is_some() {
        return Err(Error::Invalid("Choose a GitHub issue"));
    }
    let key = value["number"]
        .as_u64()
        .ok_or(Error::Provider("Missing GitHub issue number"))?
        .to_string();
    let url = Provider::Github.url(repo, &key).map_err(Error::Invalid)?;
    let title = value["title"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or(Error::Provider("Missing GitHub issue title"))?
        .to_owned();
    let labels = value["labels"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v["name"].as_str());
    let priority = labels
        .clone()
        .filter_map(priority)
        .min_by_key(|p| {
            ["urgent", "high", "normal", "low"]
                .iter()
                .position(|v| v == p)
        })
        .unwrap_or("")
        .into();
    let status = match (value["state"].as_str(), value["state_reason"].as_str()) {
        (Some("closed"), Some("not_planned")) => "archived",
        (Some("closed"), _) => "done",
        (Some("open"), _)
            if labels.clone().any(|s| {
                s.eq_ignore_ascii_case("in progress") || s.eq_ignore_ascii_case("in-progress")
            }) =>
        {
            "active"
        }
        (Some("open"), _) => "planned",
        _ => return Err(Error::Provider("Unknown GitHub issue state")),
    };
    Ok(TrackerIssue {
        key,
        url,
        title,
        body: value["body"].as_str().unwrap_or_default().into(),
        priority,
        status,
        parent: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn github_issue_identity_includes_the_repository_after_a_transfer() {
        let mut response = json!({"repository_url":"https://api.github.com/repos/org/new","number":12,"title":"Transferred issue","state":"open"});
        assert!(issue("org/old", &response).is_err());
        response["repository_url"] = json!("https://api.github.com/repos/ORG/OLD");
        assert_eq!(
            issue("org/old", &response).expect("same repository").key,
            "12"
        );
    }
}
