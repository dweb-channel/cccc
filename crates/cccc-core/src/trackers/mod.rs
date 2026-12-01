//! Read-only issue providers. The Group's saved connection fixes the credential destination.
mod github;
mod jira;
mod settings;

pub use cccc_contracts::task_source::{Provider, TaskSource, TrackerSource};
use serde_json::{Value, json};
pub use settings::TrackerSettings;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("Configure this issue source in Group settings first")]
    Unconfigured,
    #[error(
        "The issue source changed. Reload the list before importing or restore the task's connection."
    )]
    SourceChanged,
    #[error("{0}")]
    Provider(&'static str),
    #[error("Could not read or save the issue source settings")]
    Storage,
}

pub type Result<T> = std::result::Result<T, Error>;
const PAGE_SIZE: usize = 25;
const RESPONSE_LIMIT: usize = 4 * 1024 * 1024;
const TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

pub struct TrackerIssue {
    pub key: String,
    pub title: String,
    pub body: String,
    pub url: String,
    pub status: &'static str,
    pub priority: String,
    pub parent: Option<String>,
}

impl TrackerIssue {
    pub fn summary(&self) -> Value {
        json!({"key":self.key,"title":self.title,"url":self.url,"status":self.status,"priority":self.priority})
    }
}

pub struct Page {
    pub issues: Vec<TrackerIssue>,
    pub next_cursor: Option<String>,
}

impl TrackerSettings {
    pub fn instance(&self, provider: Provider) -> Result<&str> {
        match provider {
            Provider::Github => self.github_repo.as_deref(),
            Provider::Jira => self.jira.as_ref().map(|jira| jira.site.as_str()),
        }
        .ok_or(Error::Unconfigured)
    }
    pub fn list(&self, provider: Provider, query: &str, cursor: Option<&str>) -> Result<Page> {
        if query.chars().count() > 160
            || query.chars().any(char::is_control)
            || cursor.is_some_and(|c| c.len() > 2048 || c.chars().any(char::is_control))
        {
            return Err(Error::Invalid("Invalid issue search or cursor"));
        }
        match provider {
            Provider::Github => github::list(self.instance(provider)?, query, cursor),
            Provider::Jira => self
                .jira
                .as_ref()
                .ok_or(Error::Unconfigured)?
                .list(query, cursor),
        }
    }
    pub fn check_key(&self, provider: Provider, instance: &str, key: &str) -> Result<()> {
        if self.instance(provider)? != instance {
            return Err(Error::SourceChanged);
        }
        provider.url(instance, key).map_err(Error::Invalid)?;
        if provider == Provider::Jira
            && self
                .jira
                .as_ref()
                .is_some_and(|j| key.rsplit_once('-').map(|(p, _)| p) != Some(j.project.as_str()))
        {
            return Err(Error::Invalid(
                "Issue is outside the configured Jira project",
            ));
        }
        Ok(())
    }
    pub fn issue(&self, provider: Provider, instance: &str, key: &str) -> Result<TrackerIssue> {
        self.check_key(provider, instance, key)?;
        let issue = match provider {
            Provider::Github => github::get(instance, key),
            Provider::Jira => self.jira.as_ref().ok_or(Error::Unconfigured)?.get(key),
        }?;
        if issue.key != key {
            return Err(Error::Provider("The provider returned a different issue"));
        }
        Ok(issue)
    }
}

fn priority(label: &str) -> Option<&'static str> {
    let label = label.trim().to_ascii_lowercase();
    let name = label
        .strip_prefix("priority")
        .unwrap_or(&label)
        .trim_start_matches([':', '-', ' ', '/']);
    match name {
        "p0" | "urgent" | "critical" | "blocker" | "highest" => Some("urgent"),
        "p1" | "high" | "major" => Some("high"),
        "p2" | "medium" | "normal" => Some("normal"),
        "p3" | "p4" | "low" | "lowest" | "minor" | "trivial" => Some("low"),
        _ => None,
    }
}

fn number_cursor(cursor: Option<&str>, default: usize) -> Result<usize> {
    cursor.map_or(Ok(default), |c| {
        c.parse::<usize>()
            .ok()
            .filter(|n| *n >= default && *n <= i32::MAX as usize)
            .ok_or(Error::Invalid("Invalid issue page"))
    })
}
