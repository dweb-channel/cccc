use cccc_contracts::reply_question::{Answer, Question, Stored, stored};
use cccc_contracts::task_source::TaskSource;
use serde_json::{Value, json};
use std::collections::BTreeSet;

fn object(value: &Value) -> &serde_json::Map<String, Value> {
    value.as_object().expect("object")
}

#[test]
fn published_question_and_answers_round_trip_through_the_ledger() {
    let record: Value =
        serde_json::from_str(include_str!("fixtures/reply-question.json")).expect("question");
    let samples: Vec<Value> =
        serde_json::from_str(include_str!("fixtures/reply-answers.json")).expect("answers");
    // Senders supply context as message text. The writer assigns IDs to the options.
    let mut request = record.clone();
    let context = request
        .as_object_mut()
        .expect("question object")
        .remove("context")
        .expect("example context");
    for option in request["options"].as_array_mut().expect("choice options") {
        option.as_object_mut().expect("option object").remove("id");
    }
    let question = Question::from_request(&request, context.as_str().expect("context string"))
        .expect("send published question");
    assert_eq!(
        serde_json::to_value(&question).expect("write question"),
        record
    );
    let event = json!({"question": record, "text": question.text()});
    assert_eq!(stored(object(&event)), Stored::Valid(question.clone()));
    let replies: Vec<_> = samples
        .iter()
        .map(|sample| {
            let answer = Answer::parse(sample).expect("published answer");
            assert_eq!(
                serde_json::to_value(&answer).expect("write answer"),
                *sample
            );
            answer.reply_text(&question).expect("offered answer")
        })
        .collect();
    assert_eq!(
        replies,
        [
            "Selected A: Project",
            "Other:   Send a short summary first.\n",
            "Selected B: My drafts\n\nNote: I will review it this afternoon.",
        ]
    );
}

#[test]
fn task_source_schema_matches_the_durable_reader_and_writer() {
    let tools: Vec<Value> = serde_json::from_str(include_str!("../../../resources/mcp_tools.json"))
        .expect("MCP tool contract");
    let parameters = &tools
        .iter()
        .find(|tool| tool["name"] == "cccc_task")
        .expect("documented task tool")["inputSchema"]["properties"];
    let variants = parameters["source"]["anyOf"]
        .as_array()
        .expect("source variants");
    let mut seen_providers = BTreeSet::new();
    let cases: [Value; 3] =
        serde_json::from_str(include_str!("fixtures/task-sources.json")).expect("source records");
    for case in &cases {
        let variant = variants
            .iter()
            .find(|variant| variant["properties"]["kind"]["enum"][0] == case["kind"])
            .expect("documented source");
        let source: TaskSource = serde_json::from_value(case.clone()).expect("stored record");
        assert_eq!(TaskSource::parse(case).expect("operation input"), source);
        let emitted = serde_json::to_value(source).expect("write durable task source");
        assert_eq!(&emitted, case);
        let fields = object(&variant["properties"]);
        assert_eq!(
            fields.keys().collect::<BTreeSet<_>>(),
            object(&emitted).keys().collect::<BTreeSet<_>>()
        );
        for field in fields.keys() {
            let required = variant["required"]
                .as_array()
                .expect("required properties")
                .contains(&json!(field));
            let mut without = case.clone();
            without
                .as_object_mut()
                .expect("source object")
                .remove(field);
            assert_eq!(TaskSource::parse(&without).is_err(), required, "{field}");
        }
        let mut extended = case.clone();
        extended["other"] = json!(true);
        assert_eq!(
            TaskSource::parse(&extended).is_ok(),
            variant["additionalProperties"]
                .as_bool()
                .expect("extra-field policy")
        );
        if let Some(provider) = case["provider"].as_str() {
            seen_providers.insert(provider);
        }
    }
    let documented = variants
        .iter()
        .find_map(|variant| variant["properties"]["provider"]["enum"].as_array())
        .expect("tracker provider values");
    assert_eq!(
        seen_providers,
        documented
            .iter()
            .map(|value| value.as_str().expect("provider name"))
            .collect()
    );
    for (sample, key, invalid) in [
        (0, "scope_key", "  "),
        (0, "path", "docs//BACKLOG.md"),
        (0, "entry_id", "AABBCCDDEEFF"),
        (1, "provider", "other"),
        (1, "instance", "Owner/Repo"),
        (1, "key", "0"),
        (1, "synced_at", "yesterday"),
        (1, "title_at_import", " "),
        (2, "key", "31"),
        (2, "url", "https://example.org/jira/browse/ENG-33"),
    ] {
        let mut bad = cases[sample].clone();
        bad[key] = json!(invalid);
        assert!(TaskSource::parse(&bad).is_err(), "{key}: {invalid}");
    }
}
