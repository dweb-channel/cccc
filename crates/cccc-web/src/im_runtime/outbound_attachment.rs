use std::path::Path;

/// Accept only a single, portable file-name component for outbound uploads.
pub(super) fn safe_filename(value: &str) -> Option<&str> {
    let value = value.trim();
    let path = Path::new(value);
    (!value.is_empty()
        && value != "."
        && value != ".."
        && !value.contains(['/', '\\'])
        && !value.chars().any(char::is_control)
        && path.file_name().and_then(|name| name.to_str()) == Some(value))
    .then_some(value)
}
