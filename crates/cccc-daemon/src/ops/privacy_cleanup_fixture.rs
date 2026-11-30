use super::*;

pub(super) fn custom_opt_out(home: &HomeLayout, root: &std::path::Path) {
    let hooks = root.join(".gemini/config/hooks.json");
    let custom_hooks = root.join("actor-home/.gemini/config/hooks.json");
    let mut doc: Value =
        serde_json::from_slice(&std::fs::read(&custom_hooks).expect("installed custom hooks"))
            .expect("JSON");
    let user = json!({"type":"command","command":"./keep-user.sh"});
    doc["cccc-runtime-state"]["Stop"]
        .as_array_mut()
        .expect("handlers")
        .push(user.clone());
    std::fs::write(&custom_hooks, doc.to_string()).expect("user handler");
    std::fs::write(&hooks, "{broken").expect("one failing target");
    let response = call(
        home,
        "privacy_update",
        json!({"by":"user","antigravity_hooks":false}),
    );
    assert!(!response.ok, "failed cleanup must be reported");
    let remaining: Value =
        serde_json::from_slice(&std::fs::read(&custom_hooks).expect("custom hooks")).expect("JSON");
    assert_eq!(
        remaining,
        json!({"cccc-runtime-state":{"Stop":[user]}}),
        "failure at one HOME must not prevent custom HOME cleanup"
    );
    assert_eq!(
        ok(home, "privacy_get", json!({"by":"user"}))["privacy"]["antigravity_hooks"],
        true
    );
    std::fs::write(
        &hooks,
        json!({"cccc-runtime-state":antigravity_hook::hook_entry()}).to_string(),
    )
    .expect("repair failed target");
    ok(
        home,
        "privacy_update",
        json!({"by":"user","antigravity_hooks":false}),
    );
    let retried: Value =
        serde_json::from_slice(&std::fs::read(&custom_hooks).expect("user hooks")).expect("JSON");
    assert_eq!(retried, remaining);
}
