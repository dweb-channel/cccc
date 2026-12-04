use std::borrow::Cow;
use std::sync::OnceLock;

use sha2::{Digest, Sha256};

use crate::WebAssets;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WebAssetsInfo {
    pub assets_id: String,
    pub entry_script: String,
}

/// Inspect the same asset source as the HTTP handler. Embedded data is immutable;
/// disk-backed debug assets can change without restarting or recompiling Rust.
/// Unavailable assets produce no identity, never a stale compile-time fallback.
pub fn web_assets_info() -> Option<WebAssetsInfo> {
    let index = WebAssets::get("index.html")?;
    let inspect = || {
        inspect_assets(
            &index.data,
            WebAssets::iter().map(|name| name.into_owned()).collect(),
            |name| WebAssets::get(name).map(|file| file.data),
        )
    };
    if matches!(index.data, Cow::Borrowed(_)) {
        static INFO: OnceLock<Option<WebAssetsInfo>> = OnceLock::new();
        INFO.get_or_init(inspect).clone()
    } else {
        inspect()
    }
}

fn inspect_assets(
    index: &[u8],
    mut names: Vec<String>,
    read: impl Fn(&str) -> Option<Cow<'static, [u8]>>,
) -> Option<WebAssetsInfo> {
    let html = String::from_utf8_lossy(index);
    let entry_script = html
        .split("<script")
        .skip(1)
        .find_map(|script| {
            let tag = script.split('>').next()?;
            if !tag.contains("type=\"module\"") {
                return None;
            }
            tag.split("src=\"").nth(1)?.split('"').next()
        })
        .unwrap_or("")
        .to_owned();
    names.sort();
    let mut hash = Sha256::new();
    for name in names {
        // Use the same index bytes for the fingerprint and the entry identity.
        let bytes = if name == "index.html" {
            Cow::Borrowed(index)
        } else {
            read(&name)?
        };
        hash.update((name.len() as u64).to_le_bytes());
        hash.update(name.as_bytes());
        hash.update((bytes.len() as u64).to_le_bytes());
        hash.update(&bytes);
    }
    Some(WebAssetsInfo {
        assets_id: format!("{:x}", hash.finalize()),
        entry_script,
    })
}
