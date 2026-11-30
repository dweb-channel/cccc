use cccc_contracts::DaemonRequest;
use cccc_core::HomeLayout;
use serde_json::{Value, json};

fn isolated(name: &str, check: impl FnOnce(&HomeLayout, &std::path::Path)) {
    const CHILD: &str = "CCCC_TEST_PRIVACY";
    if std::env::var(CHILD).as_deref() == Ok(name) {
        let root = std::path::PathBuf::from(std::env::var_os("HOME").expect("isolated HOME"));
        let home = HomeLayout::from_path(root.join("cccc")).expect("home");
        home.initialize().expect("initialize");
        check(&home, &root);
        return;
    }
    let temp = tempfile::tempdir().expect("temp HOME");
    let filter = if name.contains("::") {
        name.to_owned()
    } else {
        format!("ops::settings::privacy_tests::{name}")
    };
    let output = std::process::Command::new(std::env::current_exe().expect("test executable"))
        .args([&filter, "--exact", "--nocapture"])
        .env(CHILD, name)
        .env("HOME", temp.path())
        .env("USERPROFILE", temp.path())
        .env_remove("CCCC_ACTOR_ID")
        .env_remove("CCCC_GROUP_ID")
        .output()
        .expect("isolated test");
    crate::ops::isolated_test::assert_one_passed(output, &filter);
}

fn call(home: &HomeLayout, op: &str, args: Value) -> cccc_contracts::DaemonResponse {
    crate::handle_request(
        home,
        &DaemonRequest {
            v: 1,
            op: op.into(),
            args: args.as_object().expect("args").clone(),
        },
    )
}

fn ok(home: &HomeLayout, op: &str, args: Value) -> Value {
    let response = call(home, op, args);
    assert!(response.ok, "{response:?}");
    serde_json::to_value(response.result).expect("result")
}

#[test]
fn privacy_defaults_off_and_disabling_removes_only_our_handlers() {
    isolated(
        "privacy_defaults_off_and_disabling_removes_only_our_handlers",
        |home, root| {
            let hooks = root.join(".gemini/config/hooks.json");
            assert_eq!(
                ok(home, "privacy_get", json!({"by":"user"}))["privacy"]["antigravity_hooks"],
                false
            );
            assert!(!hooks.exists());
            ok(
                home,
                "privacy_update",
                json!({"by":"user","antigravity_hooks":false}),
            );
            assert!(
                !hooks.parent().expect("parent").exists(),
                "default off must not create provider directories or locks"
            );
            ok(
                home,
                "privacy_update",
                json!({"by":"user","antigravity_hooks":true}),
            );
            assert_eq!(
                ok(home, "privacy_get", json!({"by":"user"}))["privacy"]["antigravity_hooks"],
                true
            );
            let our = cccc_core::antigravity_hook::hook_handler();
            let user = json!({"type":"command","command":"./my-hook.sh"});
            let saved = json!({"user-group":{"Stop":[user]},"cccc-runtime-state":{
                "enabled":false,"SessionStart":[our],"PreInvocation":[our],"Stop":[our,user],"Custom":[user]
            }});
            std::fs::create_dir_all(hooks.parent().expect("parent")).expect("config dir");
            std::fs::write(&hooks, saved.to_string()).expect("user hooks");
            ok(
                home,
                "privacy_update",
                json!({"by":"user","antigravity_hooks":false}),
            );
            let actual: Value =
                serde_json::from_slice(&std::fs::read(&hooks).expect("hooks")).expect("JSON");
            assert_eq!(
                actual,
                json!({"user-group":{"Stop":[user]},"cccc-runtime-state":{"enabled":false,"Stop":[user],"Custom":[user]}})
            );
            ok(
                home,
                "privacy_update",
                json!({"by":"user","antigravity_hooks":true}),
            );
            std::fs::write(
                &hooks,
                json!({"cccc-runtime-state":{ "enabled":true, "SessionStart":[our], "PreInvocation":[our], "Stop":[our] }}).to_string(),
            )
            .expect("owned hooks");
            ok(
                home,
                "privacy_update",
                json!({"by":"user","antigravity_hooks":false}),
            );
            let actual: Value =
                serde_json::from_slice(&std::fs::read(&hooks).expect("hooks")).expect("JSON");
            assert_eq!(actual, json!({}));
            assert_eq!(
                ok(home, "privacy_get", json!({"by":"user"}))["privacy"]["antigravity_hooks"],
                false
            );
        },
    );
}

#[test]
fn privacy_rejects_actor_bindings_and_non_boolean_values() {
    isolated(
        "privacy_rejects_actor_bindings_and_non_boolean_values",
        |home, root| {
            for op in ["privacy_get", "privacy_update"] {
                for args in [
                    json!({"antigravity_hooks":true}),
                    json!({"by":"worker","antigravity_hooks":true}),
                    json!({"by":"user","antigravity_hooks":true,"_cccc_native_binding":{}}),
                    json!({"by":"user","antigravity_hooks":true,"_cccc_native_source_binding":{}}),
                    json!({"by":"user","antigravity_hooks":true,"_cccc_web_binding":{}}),
                ] {
                    assert_eq!(
                        call(home, op, args).error.expect("refused").code,
                        "permission_denied"
                    );
                }
            }
            for value in [json!("true"), json!(null), json!(1)] {
                assert_eq!(
                    call(
                        home,
                        "privacy_update",
                        json!({"by":"user","antigravity_hooks":value})
                    )
                    .error
                    .expect("invalid bool")
                    .code,
                    "invalid_args"
                );
            }
            assert_eq!(
                ok(home, "privacy_get", json!({"by":"user"}))["privacy"]["antigravity_hooks"],
                false
            );
            assert!(!root.join(".gemini").exists());
        },
    );
}

#[test]
fn privacy_cleanup_failure_preserves_setting_and_invalid_user_configuration() {
    isolated(
        "privacy_cleanup_failure_preserves_setting_and_invalid_user_configuration",
        |home, root| {
            ok(
                home,
                "privacy_update",
                json!({"by":"user","antigravity_hooks":true}),
            );
            let hooks = root.join(".gemini/config/hooks.json");
            std::fs::create_dir_all(hooks.parent().expect("parent")).expect("config dir");
            std::fs::write(&hooks, "{broken").expect("invalid config");
            let response = call(
                home,
                "privacy_update",
                json!({"by":"user","antigravity_hooks":false}),
            );
            assert!(!response.ok, "cleanup errors must be reported");
            assert_eq!(
                std::fs::read_to_string(&hooks).expect("unchanged"),
                "{broken"
            );
            assert_eq!(
                ok(home, "privacy_get", json!({"by":"user"}))["privacy"]["antigravity_hooks"],
                true
            );
        },
    );
}

#[cfg(unix)]
#[path = "privacy_launch_tests.rs"]
mod launch;
