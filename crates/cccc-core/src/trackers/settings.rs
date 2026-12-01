use super::{Error, Result};
use crate::{HomeLayout, fs};
use cccc_contracts::task_source::{github_repo, jira_project, jira_site};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TrackerSettings {
    pub(super) github_repo: Option<String>,
    pub(super) jira: Option<Jira>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub(super) struct Jira {
    pub site: String,
    pub mode: Mode,
    pub email: String,
    pub project: String,
    pub token: String,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Mode {
    Cloud,
    Server,
}

impl TrackerSettings {
    /// The Group ID is supplied by a loaded Group, never a caller-provided path.
    pub fn path(home: &HomeLayout, group: &crate::GroupDoc) -> std::path::PathBuf {
        home.root()
            .join("state/secrets/trackers")
            .join(format!("{}.json", group.group_id))
    }
    pub fn read(path: &Path) -> Result<Self> {
        match fs::read_json(path) {
            Ok(settings) => Ok(settings),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(_) => Err(Error::Storage),
        }
    }
    pub fn update(
        &mut self,
        path: &Path,
        repo: Option<&Value>,
        jira: Option<&Value>,
    ) -> Result<()> {
        if let Some(value) = repo {
            self.github_repo = match value {
                Value::Null => None,
                Value::String(s) if s.trim().is_empty() => None,
                Value::String(s) => Some(
                    github_repo(s.trim())
                        .ok_or(Error::Invalid("Use owner/repository for GitHub"))?,
                ),
                _ => return Err(Error::Invalid("Use owner/repository for GitHub")),
            };
        }
        if let Some(value) = jira {
            self.jira = if value.is_null() {
                None
            } else {
                Some(Jira::from_input(value, self.jira.as_ref())?)
            };
        }
        fs::write_secret_json(path, self).map_err(|_| Error::Storage)
    }
    pub fn public(&self) -> Value {
        json!({"github_repo":self.github_repo,"jira":self.jira.as_ref().map(|j|json!({"site":j.site,"project":j.project,"mode":j.mode,"email":j.email,"configured":true}))})
    }
}

impl Jira {
    fn from_input(value: &Value, previous: Option<&Self>) -> Result<Self> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Input {
            site: String,
            project: String,
            mode: Mode,
            #[serde(default)]
            email: String,
            #[serde(default)]
            token: String,
        }
        let input: Input = serde_json::from_value(value.clone())
            .map_err(|_| Error::Invalid("Invalid Jira connection settings"))?;
        let site = jira_site(input.site.trim()).ok_or(Error::Invalid(
            "Enter a Jira HTTPS site without credentials, query or fragment",
        ))?;
        let project = input.project.trim().to_ascii_uppercase();
        if !jira_project(&project) {
            return Err(Error::Invalid("Enter a Jira project key"));
        }
        let email = match input.mode {
            Mode::Cloud
                if !input.email.trim().contains('@') || input.email.contains([':', '\r', '\n']) =>
            {
                return Err(Error::Invalid("Enter the Jira Cloud account email"));
            }
            Mode::Cloud => input.email.trim().to_owned(),
            Mode::Server => String::new(),
        };
        let token = if input.token.trim().is_empty() {
            previous
                .filter(|j| j.site == site && j.mode == input.mode && j.email == email)
                .map(|j| j.token.clone())
                .ok_or(Error::Invalid("Enter a token for this Jira connection"))?
        } else {
            input.token.trim().to_owned()
        };
        if token.chars().any(char::is_control) {
            return Err(Error::Invalid("Invalid Jira token"));
        }
        Ok(Self {
            site,
            project,
            mode: input.mode,
            email,
            token,
        })
    }
}
