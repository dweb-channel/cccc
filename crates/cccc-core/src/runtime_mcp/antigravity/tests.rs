use super::*;
use serde_json::json;

fn environment(root: &Path) -> BTreeMap<String, String> {
    BTreeMap::from([
        ("HOME".into(), root.display().to_string()),
        ("USERPROFILE".into(), root.display().to_string()),
    ])
}

fn write(path: &Path, value: &Value) {
    std::fs::create_dir_all(path.parent().expect("parent")).expect("directories");
    std::fs::write(path, serde_json::to_vec(value).expect("json")).expect("config");
}

fn ready() -> Value {
    json!({"command":"cccc","args":["mcp"],"disabled":false})
}

#[test]
fn malformed_configuration_is_preserved_before_invoking_native_cli() {
    for relative in [
        ".gemini/config/mcp_config.json",
        "project/.agents/mcp_config.json",
    ] {
        for bytes in ["{broken", "[]", r#"{"mcpServers":null}"#] {
            let temp = tempfile::tempdir().expect("tempdir");
            let path = temp.path().join(relative);
            std::fs::create_dir_all(path.parent().expect("parent")).expect("dir");
            std::fs::write(&path, bytes).expect("malformed config");
            let error = ensure(
                &temp.path().join("project"),
                &environment(temp.path()),
                || panic!("no mutation"),
            )
            .expect_err("invalid config");
            assert_eq!(error.kind(), io::ErrorKind::InvalidData);
            assert_eq!(std::fs::read_to_string(path).expect("read"), bytes);
        }
    }
}

#[test]
fn registration_leaves_provider_preferences_and_hooks_untouched() {
    let temp = tempfile::tempdir().expect("tempdir");
    let path = temp.path().join(".gemini/config/mcp_config.json");
    let settings = temp.path().join(".gemini/antigravity-cli/settings.json");
    let cwd = temp.path().join("project");
    let env = environment(temp.path());
    ensure(&cwd, &env, || {
        write(&path, &json!({"mcpServers":{"cccc":ready()}}));
        Ok(())
    })
    .expect("register with no existing preferences");
    assert!(!settings.exists());
    assert!(!settings.with_extension("cccc.lock").exists());
    let ready_root = temp.path().join("already-ready");
    let ready_path = ready_root.join(".gemini/config/mcp_config.json");
    write(&ready_path, &json!({"mcpServers":{"cccc":ready()}}));
    for (case, root, preferences, hook) in [
        (
            "user preferences after registration",
            temp.path(),
            br#"{"showFeedbackSurvey":true,"model":"chosen-model"}"#.as_slice(),
            None,
        ),
        (
            "ready registration with malformed preferences",
            ready_root.as_path(),
            b"{broken".as_slice(),
            Some(b"{broken".as_slice()),
        ),
    ] {
        let settings = root.join(".gemini/antigravity-cli/settings.json");
        let hooks = root.join(".gemini/config/hooks.json");
        std::fs::create_dir_all(settings.parent().expect("settings dir")).expect("settings dir");
        std::fs::write(&settings, preferences).expect("provider preferences fixture");
        if let Some(hook) = hook {
            std::fs::write(&hooks, hook).expect("hook fixture");
        }
        ensure(&root.join("project"), &environment(root), || {
            panic!("unexpected provider registration: {case}")
        })
        .expect("existing ready registration");
        assert_eq!(
            std::fs::read(&settings).expect("read preferences"),
            preferences,
            "{case}"
        );
        assert!(!settings.with_extension("cccc.lock").exists(), "{case}");
        if let Some(hook) = hook {
            assert_eq!(std::fs::read(&hooks).expect("read hooks"), hook, "{case}");
            assert!(!hooks.with_extension("cccc.lock").exists(), "{case}");
            assert!(!ready_path.with_extension("cccc.lock").exists(), "{case}");
        }
    }
}

#[test]
fn effective_entry_must_keep_bootstrap_available_and_inherit_actor_context() {
    for patch in [
        json!({"disabled":true}),
        json!({"disabledTools":["cccc_bootstrap"]}),
        json!({"env":{"CCCC_ACTOR_ID":"old"}}),
        json!({"env":{"PATH":"/wrong"}}),
        json!({"cwd":"/wrong"}),
        json!({"serverUrl":"https://example.invalid"}),
    ] {
        let mut entry = ready();
        entry
            .as_object_mut()
            .expect("object")
            .extend(patch.as_object().expect("patch").clone());
        assert!(!matches(&entry));
    }
    let mut entry = ready();
    entry["env"] = json!({"UNRELATED":"keep"});
    assert!(matches(&entry));
}

#[test]
fn concurrent_instances_do_not_race_native_registration() {
    use std::sync::{
        Arc, Barrier,
        atomic::{AtomicUsize, Ordering},
    };
    let temp = tempfile::tempdir().expect("tempdir");
    let calls = AtomicUsize::new(0);
    let barrier = Arc::new(Barrier::new(2));
    std::thread::scope(|scope| {
        for _ in 0..2 {
            let barrier = barrier.clone();
            let root = temp.path();
            let calls = &calls;
            scope.spawn(move || {
                barrier.wait();
                ensure(&root.join("project"), &environment(root), || {
                    calls.fetch_add(1, Ordering::SeqCst);
                    std::thread::sleep(std::time::Duration::from_millis(30));
                    write(
                        &root.join(".gemini/config/mcp_config.json"),
                        &json!({"mcpServers":{"cccc":ready()}}),
                    );
                    Ok(())
                })
                .expect("concurrent setup");
            });
        }
    });
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[test]
fn windows_mixed_case_userprofile_override_aligns_mcp_setup_and_onboarding_gate() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home_a = temp.path().join("home-a");
    let home_b = temp.path().join("home-b");
    let cwd = temp.path().join("project");
    std::fs::create_dir_all(&home_a).expect("home a");
    std::fs::create_dir_all(&home_b).expect("home b");
    let inherited = vec![("USERPROFILE".to_owned(), home_a.display().to_string())];
    let actor_env = BTreeMap::from([("userprofile".to_owned(), home_b.display().to_string())]);
    let resolved = cccc_runtime::resolve_antigravity_home_from(&cwd, &actor_env, inherited, true)
        .expect("resolved windows home");
    assert_eq!(
        resolved, home_b,
        "case-insensitive Windows override must resolve both setup and gate to home B"
    );
    let mcp_b = home_b.join(".gemini/config/mcp_config.json");
    let configured = ensure_in_home(&cwd, &resolved, || {
        write(&mcp_b, &json!({"mcpServers":{"cccc":ready()}}));
        Ok(())
    })
    .expect("setup in home B");
    assert_eq!(configured, mcp_b);
    assert!(
        !home_a.join(".gemini/config/mcp_config.json").exists(),
        "inherited USERPROFILE=A must not be touched when actor sets userprofile=B"
    );
    assert_eq!(
        resolved.join(".gemini/antigravity-cli/cache/onboarding.json"),
        home_b.join(".gemini/antigravity-cli/cache/onboarding.json")
    );
}
