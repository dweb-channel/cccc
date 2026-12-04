use serde_json::{Value, json};
use std::io;
use tokio::io::{AsyncBufRead, AsyncBufReadExt};

pub(super) const EVENT_QUEUE_CAPACITY: usize = 8;
pub(super) const MAX_EVENT_BYTES: usize = 256 * 1024;
const MAX_BUFFERED_ITEMS: usize = 1_024;

pub(super) enum BoundedLine {
    Data(Vec<u8>),
    TooLong,
}

pub(super) async fn read_bounded_line<R>(reader: &mut R) -> io::Result<Option<BoundedLine>>
where
    R: AsyncBufRead + Unpin,
{
    let mut line = Vec::new();
    let mut too_long = false;
    loop {
        let available = reader.fill_buf().await?;
        if available.is_empty() {
            return if line.is_empty() && !too_long {
                Ok(None)
            } else if too_long {
                Ok(Some(BoundedLine::TooLong))
            } else {
                Ok(Some(BoundedLine::Data(line)))
            };
        }

        let newline = available.iter().position(|byte| *byte == b'\n');
        let payload_len = newline.unwrap_or(available.len());
        if !too_long {
            if line.len().saturating_add(payload_len) > MAX_EVENT_BYTES {
                line.clear();
                too_long = true;
            } else {
                line.extend_from_slice(&available[..payload_len]);
            }
        }
        let consumed = newline.map_or(available.len(), |index| index + 1);
        reader.consume(consumed);

        if newline.is_some() {
            if too_long {
                return Ok(Some(BoundedLine::TooLong));
            }
            if line.last() == Some(&b'\r') {
                line.pop();
            }
            return Ok(Some(BoundedLine::Data(line)));
        }
    }
}

pub(super) struct OutputBuffer {
    items: Vec<Value>,
    remaining_chars: usize,
    media_count: usize,
    media_bytes: usize,
    truncated: bool,
}

impl OutputBuffer {
    pub(super) fn new(max_output_tokens: usize) -> Self {
        Self {
            items: Vec::new(),
            remaining_chars: max_output_tokens.saturating_mul(4).max(1),
            media_count: 0,
            media_bytes: 0,
            truncated: false,
        }
    }

    pub(super) fn push(&mut self, item: Value) {
        if self.remaining_chars == 0 || self.items.len() >= MAX_BUFFERED_ITEMS {
            self.truncated = true;
            return;
        }
        let text = content_text(&item);
        let length = text.chars().count();
        let cost = length.max(1);
        if cost > self.remaining_chars {
            let prefix = text.chars().take(self.remaining_chars).collect::<String>();
            self.items
                .push(json!({"type":"text","text":format!("{prefix}\n[truncated]")}));
            self.remaining_chars = 0;
            self.truncated = true;
            return;
        }
        self.items.push(item);
        self.remaining_chars -= cost;
    }

    pub(super) fn mark_truncated(&mut self) {
        self.truncated = true;
    }

    pub(super) fn push_media(&mut self, item: Value) -> Result<(), String> {
        let data = if item["type"] == "resource" {
            item.get("resource")
                .and_then(|resource| resource.get("blob"))
        } else {
            item.get("data")
        }
        .and_then(Value::as_str)
        .ok_or("media result is missing data")?;
        let bytes = data.len().div_ceil(4) * 3
            - data
                .bytes()
                .rev()
                .take_while(|b| *b == b'=')
                .take(2)
                .count();
        if self.media_count >= 4 || self.items.len() >= MAX_BUFFERED_ITEMS {
            return Err("media output limit reached (4 per result); read fewer files or yield before reading more".into());
        }
        if bytes > crate::file_read::MAX_MEDIA_BYTES.saturating_sub(self.media_bytes) {
            return Err("media output exceeds the 20 MiB total per result; use fewer/smaller files or yield before reading more".into());
        }
        // Binary media has its own bound. It must not be truncated as text or
        // consume the text budget merely because its transport uses base64.
        self.media_count += 1;
        self.media_bytes += bytes;
        self.items.push(item);
        Ok(())
    }

    pub(super) fn into_parts(self) -> (Vec<Value>, bool) {
        (self.items, self.truncated)
    }
}

pub(super) fn is_native_media(item: &Value) -> bool {
    item["type"] == "image"
        || (item["type"] == "resource"
            && matches!(
                item["resource"]["mimeType"].as_str(),
                Some("application/pdf" | crate::file_read::PPTX_MIME)
            ))
}

pub(super) fn content_text(item: &Value) -> String {
    let kind = item.get("type").and_then(Value::as_str).unwrap_or("text");
    if kind == "image" {
        format!(
            "[Image: {}]",
            item.get("mimeType")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
        )
    } else if kind == "resource" && is_native_media(item) {
        format!(
            "[Original file: {}]",
            item["resource"]["mimeType"].as_str().unwrap_or("unknown")
        )
    } else if kind == "text" {
        item.get("text")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned()
    } else {
        serde_json::to_string(item).unwrap_or_else(|_| item.to_string())
    }
}
