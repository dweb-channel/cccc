use super::{ContextDoc, TASK_STATUSES, TASK_TYPES, WAITING_ON, create};
use serde_json::{Value, json};
use std::collections::BTreeSet;

#[test]
fn mcp_task_choices_match_values_accepted_by_context_sync() {
    let tools: Vec<Value> =
        serde_json::from_str(include_str!("../../../../resources/mcp_tools.json"))
            .expect("MCP tool catalog");
    let task = tools
        .iter()
        .find(|tool| tool["name"] == "cccc_task")
        .expect("task tool");
    let fields = &task["inputSchema"]["properties"];

    for (parameter, field, values) in [
        ("status", "status", TASK_STATUSES),
        ("type", "task_type", TASK_TYPES),
        ("waiting_on", "waiting_on", WAITING_ON),
    ] {
        let advertised: BTreeSet<_> = fields[parameter]["enum"]
            .as_array()
            .expect("choices")
            .iter()
            .map(|value| value.as_str().expect("wire string"))
            .collect();
        assert_eq!(advertised, values.iter().copied().collect(), "{parameter}");
        for choice in advertised {
            let mut document = ContextDoc::default();
            let mut payload = json!({"op":"task.create", "title":"release"})
                .as_object()
                .expect("task.create arguments")
                .clone();
            payload.insert(field.into(), json!(choice));
            create(&mut document, &payload, "user").expect("advertised value accepted");
            assert_eq!(document.tasks[0][field], choice, "{parameter}");
        }
    }
}
