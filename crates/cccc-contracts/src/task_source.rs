//! Durable references attached to Context tasks.
use crate::backlog::BacklogSource;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use url::{Host, Url};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Github,
    Jira,
}
impl Provider {
    pub fn name(self) -> &'static str {
        match self {
            Self::Github => "github",
            Self::Jira => "jira",
        }
    }
    pub fn url(self, instance: &str, key: &str) -> Result<String, &'static str> {
        match self {
            Self::Github
                if github_repo(instance).as_deref() == Some(instance) && positive_number(key) =>
            {
                Ok(format!("https://github.com/{instance}/issues/{key}"))
            }
            Self::Jira
                if jira_site(instance).as_deref() == Some(instance)
                    && key.rsplit_once('-').is_some_and(|(project, n)| {
                        jira_project(project) && positive_number(n)
                    }) =>
            {
                Ok(format!("{instance}/browse/{key}"))
            }
            _ => Err("Invalid tracker instance or issue key"),
        }
    }
}
pub fn github_repo(value: &str) -> Option<String> {
    let (owner, repo) = value.split_once('/')?;
    let valid = |s: &str| {
        !s.is_empty()
            && s.len() <= 100
            && !matches!(s, "." | "..")
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
    };
    (valid(owner) && valid(repo)).then(|| value.to_ascii_lowercase())
}
pub fn jira_project(value: &str) -> bool {
    value.len() <= 100
        && value.as_bytes().first().is_some_and(u8::is_ascii_uppercase)
        && value
            .bytes()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
}
pub fn jira_site(value: &str) -> Option<String> {
    let url = Url::parse(value).ok()?;
    let loopback = matches!(url.host(),Some(Host::Ipv4(ip)) if ip.is_loopback())
        || matches!(url.host(),Some(Host::Ipv6(ip)) if ip.is_loopback());
    (url.has_host()
        && (url.scheme() == "https" || (url.scheme() == "http" && loopback))
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none())
    .then(|| url.as_str().trim_end_matches('/').to_owned())
}
fn positive_number(value: &str) -> bool {
    value
        .as_bytes()
        .first()
        .is_some_and(|n| (b'1'..=b'9').contains(n))
        && value.parse::<u64>().is_ok()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TrackerSource {
    pub provider: Provider,
    pub instance: String,
    pub key: String,
    pub url: String,
    pub title_at_import: String,
    pub synced_at: String,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    try_from = "Map<String, Value>"
)]
pub enum TaskSource {
    Backlog(BacklogSource),
    Tracker(TrackerSource),
}
impl TaskSource {
    pub fn parse(value: &Value) -> Result<Self, &'static str> {
        Self::try_from(value.as_object().ok_or("Invalid task source")?.clone())
    }
}

impl TryFrom<Map<String, Value>> for TaskSource {
    type Error = &'static str;

    fn try_from(mut fields: Map<String, Value>) -> Result<Self, Self::Error> {
        let kind = fields
            .remove("kind")
            .unwrap_or_else(|| Value::from("backlog"));
        let data = Value::Object(fields);
        let source = match kind.as_str() {
            Some("backlog") => {
                Self::Backlog(serde_json::from_value(data).map_err(|_| "Invalid backlog source")?)
            }
            Some("tracker") => {
                Self::Tracker(serde_json::from_value(data).map_err(|_| "Invalid tracker source")?)
            }
            _ => return Err("Invalid task source kind"),
        };
        match &source {
            Self::Backlog(b) => b.validate()?,
            Self::Tracker(t) => {
                if t.url != t.provider.url(&t.instance, &t.key)?
                    || t.title_at_import.trim().is_empty()
                    || chrono::DateTime::parse_from_rfc3339(&t.synced_at).is_err()
                {
                    return Err("Invalid tracker source metadata");
                }
            }
        }
        Ok(source)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn serde_reads_legacy_backlog_and_writes_its_explicit_kind() {
        let legacy = json!({"scope_key":"project","path":"BACKLOG.md","entry_id":"abcdef123456"});
        let source = serde_json::from_value::<TaskSource>(legacy.clone()).expect("legacy backlog");
        let mut tagged = legacy;
        tagged["kind"] = json!("backlog");
        assert_eq!(serde_json::to_value(&source).expect("source"), tagged);
        assert_eq!(
            source,
            serde_json::from_value(tagged.clone()).expect("tagged backlog")
        );
        tagged["kind"] = Value::Null;
        assert!(serde_json::from_value::<TaskSource>(tagged).is_err());
    }
}
