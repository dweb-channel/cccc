use super::settings::{Jira, Mode};
use super::*;
use reqwest::blocking::Client;
use std::io::Read;

const FIELDS: &str = "summary,description,status,priority,labels,parent,resolution";

impl Jira {
    fn api(&self, path: &str, query: &[(&str, String)]) -> Result<Value> {
        let version = if self.mode == Mode::Cloud { 3 } else { 2 };
        let client = Client::builder()
            .timeout(TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| Error::Provider("Could not initialize Jira connection"))?;
        let request = client
            .get(format!("{}/rest/api/{version}/{path}", self.site))
            .query(query);
        let request = match self.mode {
            Mode::Cloud => request.basic_auth(&self.email, Some(&self.token)),
            Mode::Server => request.bearer_auth(&self.token),
        };
        let response = request
            .send()
            .map_err(|_| Error::Provider("Could not reach the configured Jira site"))?;
        if !response.status().is_success() {
            return Err(Error::Provider(match response.status().as_u16() {
                401 | 403 => "Jira denied access. Check the connection and project permissions.",
                404 => "Jira issue or project was not found",
                429 => "Jira rate limit reached. Try again later.",
                _ => "Jira did not accept the issue read",
            }));
        }
        let mut bytes = Vec::new();
        response
            .take((RESPONSE_LIMIT + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| Error::Provider("Incomplete Jira response"))?;
        if bytes.len() > RESPONSE_LIMIT {
            return Err(Error::Provider("Jira response is too large"));
        }
        serde_json::from_slice(&bytes).map_err(|_| Error::Provider("Invalid Jira response"))
    }
    pub(super) fn list(&self, query: &str, cursor: Option<&str>) -> Result<Page> {
        let mut jql = format!("project = \"{}\"", self.project);
        if !query.is_empty() {
            let escaped = query.replace('\\', "\\\\").replace('"', "\\\"");
            jql.push_str(&format!(" AND summary ~ \"{escaped}\""));
        }
        jql.push_str(" ORDER BY updated DESC, key ASC");
        let mut params = vec![
            ("jql", jql),
            ("fields", FIELDS.into()),
            ("maxResults", PAGE_SIZE.to_string()),
        ];
        let mut start = 0;
        let path = match self.mode {
            Mode::Cloud => {
                if let Some(c) = cursor {
                    params.push(("nextPageToken", c.into()));
                }
                "search/jql"
            }
            Mode::Server => {
                start = number_cursor(cursor, 0)?;
                params.push(("startAt", start.to_string()));
                "search"
            }
        };
        let result = self.api(path, &params)?;
        let rows = result["issues"]
            .as_array()
            .ok_or(Error::Provider("Missing Jira issue list"))?;
        let next_cursor = match self.mode {
            Mode::Cloud => result["nextPageToken"]
                .as_str()
                .filter(|s| !s.is_empty() && result["isLast"] != true)
                .map(str::to_owned),
            Mode::Server => {
                let end = start + rows.len();
                (!rows.is_empty() && (end as u64) < result["total"].as_u64().unwrap_or_default())
                    .then(|| end.to_string())
            }
        };
        let issues = rows
            .iter()
            .map(|row| self.issue(row))
            .collect::<Result<Vec<_>>>()?;
        Ok(Page {
            issues,
            next_cursor,
        })
    }
    pub(super) fn get(&self, key: &str) -> Result<TrackerIssue> {
        self.issue(&self.api(&format!("issue/{key}"), &[("fields", FIELDS.into())])?)
    }
    fn issue(&self, row: &Value) -> Result<TrackerIssue> {
        let key = row["key"]
            .as_str()
            .filter(|s| s.rsplit_once('-').is_some_and(|(p, _)| p == self.project))
            .ok_or(Error::Provider(
                "Jira returned an issue outside the configured project",
            ))?
            .to_owned();
        let url = Provider::Jira
            .url(&self.site, &key)
            .map_err(Error::Invalid)?;
        let fields = &row["fields"];
        let title = fields["summary"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or(Error::Provider("Missing Jira issue summary"))?
            .to_owned();
        let status = &fields["status"];
        let canceled = [&status["name"], &fields["resolution"]["name"]]
            .iter()
            .filter_map(|s| s.as_str())
            .any(|s| {
                matches!(
                    s.to_ascii_lowercase().as_str(),
                    "cancelled" | "canceled" | "won't do" | "won't fix"
                )
            });
        let status = if canceled {
            "archived"
        } else {
            match status["statusCategory"]["key"].as_str() {
                Some("indeterminate") => "active",
                Some("done") => "done",
                Some("new" | "undefined") => "planned",
                _ => return Err(Error::Provider("Unknown Jira status category")),
            }
        };
        let body = match &fields["description"] {
            Value::String(s) => s.clone(),
            doc => adf_text(doc),
        };
        let priority = fields["priority"]["name"]
            .as_str()
            .and_then(priority)
            .or_else(|| {
                fields["labels"]
                    .as_array()?
                    .iter()
                    .filter_map(Value::as_str)
                    .find_map(priority)
            })
            .unwrap_or_default()
            .into();
        Ok(TrackerIssue {
            key,
            url,
            title,
            body,
            priority,
            status,
            parent: fields["parent"]["key"].as_str().map(str::to_owned),
        })
    }
}

// ADF text nodes are inline; paragraph boundaries and hard breaks are meaningful in task notes.
fn adf_text(doc: &Value) -> String {
    fn append(node: &Value, text: &mut String) {
        match node["type"].as_str() {
            Some("text") => text.push_str(node["text"].as_str().unwrap_or_default()),
            Some("hardBreak") => text.push('\n'),
            Some("mention") => text.push_str(node["attrs"]["text"].as_str().unwrap_or_default()),
            Some("inlineCard") => text.push_str(node["attrs"]["url"].as_str().unwrap_or_default()),
            kind => {
                for child in node["content"].as_array().into_iter().flatten() {
                    append(child, text);
                }
                if matches!(kind, Some("paragraph" | "heading" | "codeBlock")) {
                    text.push('\n');
                }
            }
        }
    }
    let mut text = String::new();
    append(doc, &mut text);
    text.trim_end_matches('\n').to_owned()
}
