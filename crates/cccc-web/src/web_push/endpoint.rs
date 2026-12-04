//! A push endpoint is a URL the browser supplies and the Web process will
//! POST to, so only the push services browsers use are accepted: no other
//! host, no address literal, no credentials and no other port.

use url::{Host, Url};

const MAX_LEN: usize = 2048;
/// Chrome and other Chromium browsers, Firefox, and Safari.
const HOSTS: &[&str] = &[
    "fcm.googleapis.com",
    "updates.push.services.mozilla.com",
    "web.push.apple.com",
];
/// Edge's Windows Notification Service hosts and Apple's other push hosts.
const HOST_SUFFIXES: &[&str] = &[".notify.windows.com", ".push.apple.com"];
/// Chrome Beta, Dev and Canary subscribe through Google's staging endpoint
/// (Chromium's `kPushMessagingStagingGcmEndpoint`); only that path is taken.
const STAGING_HOST: &str = "jmt17.google.com";
const STAGING_PATH: &str = "/fcm/send/";

pub(crate) fn validate(endpoint: &str) -> Option<Url> {
    if endpoint.len() > MAX_LEN {
        return None;
    }
    let url = Url::parse(endpoint).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let Some(Host::Domain(host)) = url.host() else {
        return None;
    };
    let host = host.to_ascii_lowercase();
    (HOSTS.contains(&host.as_str())
        || HOST_SUFFIXES.iter().any(|suffix| host.ends_with(suffix))
        || (host == STAGING_HOST && url.path().starts_with(STAGING_PATH)))
    .then_some(url)
}

/// The push service origin a VAPID token is addressed to.
pub(crate) fn audience(url: &Url) -> String {
    url.origin().ascii_serialization()
}
