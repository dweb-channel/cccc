//! Preserve native images for Codex MCP clients that prefer structuredContent.
//!
//! Codex CLI 0.166.0 identified itself as `codex-mcp-client` in an isolated
//! initialize handshake. With both fields present it sent only structuredContent
//! to the model; with the same content and no structuredContent it sent the PNG
//! as input_image. This adapter is enabled only for that client identity.
use serde_json::{Value, json};

pub(crate) const CODEX_MCP_CLIENT: &str = "codex-mcp-client";

/// Convert only final tool results containing images; internal/nested results
/// and other clients retain their original structured metadata.
pub(crate) fn preserve_images(is_codex: bool, request: &Value, response: &mut Value) {
    if !is_codex || request.get("method").and_then(Value::as_str) != Some("tools/call") {
        return;
    }
    let Some(result) = response.get_mut("result").and_then(Value::as_object_mut) else {
        return;
    };
    let Some(structured) = result.get("structuredContent").cloned() else {
        return;
    };
    // Native MCP error receipts are required to retain machine-readable errors.
    if result.get("isError").and_then(Value::as_bool) == Some(true)
        && structured.get("error").is_some()
    {
        return;
    }
    let Some(content) = result.get_mut("content").and_then(Value::as_array_mut) else {
        return;
    };
    if !content
        .iter()
        .any(|item| item.get("type").and_then(Value::as_str) == Some("image"))
    {
        return;
    }
    // Most CCCC tools already include the same JSON in content[0]. Keep any
    // additional structured fields as text too, without duplicating the usual
    // case or discarding a tool's existing content.
    let has_metadata = content.iter().any(|item| {
        item.get("type").and_then(Value::as_str) == Some("text")
            && item
                .get("text")
                .and_then(Value::as_str)
                .and_then(|text| serde_json::from_str::<Value>(text).ok())
                .is_some_and(|value| value == structured)
    });
    if !has_metadata {
        let Ok(text) = serde_json::to_string(&structured) else {
            return;
        };
        content.push(json!({"type":"text", "text":text}));
    }
    result.remove("structuredContent");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call() -> Value {
        json!({"method":"tools/call", "id":1, "params":{"name":"cccc_file"}})
    }

    fn image_response() -> Value {
        let metadata = json!({"path":"fixture.png", "bytes":3, "mime_type":"image/png"});
        json!({"jsonrpc":"2.0", "id":1, "result":{
            "content":[{"type":"text", "text":metadata.to_string()},
                       {"type":"image", "mimeType":"image/png", "data":"YWJj"}],
            "structuredContent":metadata
        }})
    }

    #[test]
    fn codex_tool_images_preserve_metadata_once_and_keep_the_original_content() {
        let file = image_response();
        let state = json!({"status":"running","cell_id":"fixture-cell"});
        for (tool, metadata, extra) in [
            (
                "cccc_file",
                file["result"]["structuredContent"].clone(),
                false,
            ),
            (
                "cccc_file",
                file["result"]["structuredContent"].clone(),
                true,
            ),
            ("cccc_code_exec", state.clone(), false),
            ("cccc_code_wait", state, false),
        ] {
            let request = json!({"method":"tools/call","id":1,"params":{"name":tool}});
            let content =
                json!([{"type":"text","text":metadata.to_string()},file["result"]["content"][1]]);
            let mut metadata = metadata;
            if extra {
                metadata["extra"] = json!("retained");
            }
            let mut response = json!({"jsonrpc":"2.0","id":1,"result":{"content":content,"structuredContent":metadata}});
            preserve_images(true, &request, &mut response);
            assert!(
                response["result"].get("structuredContent").is_none(),
                "{tool} extra={extra}"
            );
            let result = response["result"]["content"]
                .as_array()
                .expect("converted content");
            let original = content.as_array().expect("original content");
            assert_eq!(&result[..original.len()], original, "{tool} extra={extra}");
            assert_eq!(
                result.len(),
                original.len() + usize::from(extra),
                "{tool} extra={extra}"
            );
            let metadata_index = if extra { 2 } else { 0 };
            let retained: Value = serde_json::from_str(
                result[metadata_index]["text"]
                    .as_str()
                    .expect("metadata text"),
            )
            .expect("metadata JSON");
            assert_eq!(retained, metadata, "{tool} extra={extra}");
        }
    }

    #[test]
    fn image_conversion_preserves_ineligible_responses() {
        let mut error = image_response();
        error["result"]["isError"] = json!(true);
        error["result"]["structuredContent"]["error"] = json!({"code":"fixture"});
        let mut text = image_response();
        text["result"]["content"][1] = json!({"type":"text","text":"plain"});
        let mut resource = image_response();
        resource["result"]["content"][1] =
            json!({"type":"resource","resource":{"mimeType":"application/pdf","blob":"YWJj"}});
        for (case, codex, request, original) in [
            ("other client", false, call(), image_response()),
            (
                "tool listing",
                true,
                json!({"method":"tools/list"}),
                image_response(),
            ),
            ("plain text", true, call(), text),
            ("embedded resource", true, call(), resource),
            ("structured daemon error with an image", true, call(), error),
        ] {
            let mut result = original.clone();
            preserve_images(codex, &request, &mut result);
            assert_eq!(result, original, "{case}");
        }
    }
}
