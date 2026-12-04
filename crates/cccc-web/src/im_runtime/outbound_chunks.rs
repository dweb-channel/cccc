/// Split a message without dropping or rewriting any Unicode scalar values.
///
/// Platform limits are expressed in characters rather than UTF-8 bytes.  An
/// optional line limit is also enforced for APIs (DingTalk/WeCom) that reject
/// otherwise short messages containing too many lines.
pub(super) fn split_message(text: &str, max_chars: usize, max_lines: Option<usize>) -> Vec<String> {
    if text.is_empty() || max_chars == 0 {
        return Vec::new();
    }
    let max_lines = max_lines.filter(|limit| *limit > 0);
    let mut chunks = Vec::new();
    let mut start = 0;
    let mut chars = 0;
    let mut lines = 1;

    for (index, character) in text.char_indices() {
        let exceeds_chars = chars >= max_chars;
        let exceeds_lines = character == '\n' && max_lines.is_some_and(|limit| lines >= limit);
        if index > start && (exceeds_chars || exceeds_lines) {
            chunks.push(text[start..index].to_owned());
            start = index;
            chars = 0;
            lines = 1;
        }
        chars += 1;
        if character == '\n' {
            lines += 1;
        }
    }
    if start < text.len() {
        chunks.push(text[start..].to_owned());
    }
    chunks
}

pub(super) fn fits_message(text: &str, max_chars: usize, max_lines: Option<usize>) -> bool {
    text.chars().count() <= max_chars
        && max_lines.is_none_or(|limit| text.split('\n').count() <= limit)
}
