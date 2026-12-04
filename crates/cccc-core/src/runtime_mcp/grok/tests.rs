use super::*;
use serde_json::json;

const CURRENT: &str = "[mcp_servers.cccc]\ncommand='${CCCC_CLI:-cccc}'\nargs=['mcp']\n";
fn report(path: &Path, target: &str) -> Vec<u8> {
    serde_json::to_vec(&json!({"mcpServers":[{
        "name":"cccc","transport":"stdio","target":target,
        "source":{"type":"configToml","path":path}
    }]}))
    .expect("report")
}

#[test]
fn malformed_configuration_never_reaches_the_native_writer_or_error_output() {
    let temp = tempfile::tempdir().expect("tempdir");
    let config = temp.path().join("config.toml");
    for raw in [
        "private-fixture-token =",
        "mcp_servers=3",
        "[mcp_servers]\ncccc=42",
    ] {
        std::fs::write(&config, raw).expect("config");
        let error = ensure_entry(&config, Path::new("/current/cccc"), |_| {
            panic!("malformed input must not reach native configuration commands")
        })
        .expect_err("invalid config");
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(!error.to_string().contains("private-fixture-token"));
        assert_eq!(
            std::fs::read_to_string(&config).expect("unchanged config"),
            raw
        );
    }
}

#[test]
fn validates_native_inspection_and_post_write_visibility() {
    let temp = tempfile::tempdir().expect("tempdir");
    let config = temp.path().join("config.toml");
    let error = ensure_entry(&config, Path::new("/current/cccc"), |_| Ok(b"{}".to_vec()))
        .expect_err("invalid report is not an empty catalog");
    assert!(
        error
            .to_string()
            .contains("invalid MCP configuration report")
    );
    let mut additions = 0;
    let error = ensure_entry(&config, Path::new("/current/cccc"), |args| {
        if args[0] == "mcp" {
            additions += 1;
            std::fs::write(&config, CURRENT)?;
        }
        Ok(br#"{"mcpServers":[]}"#.to_vec())
    })
    .expect_err("native command success is not effective configuration");
    assert_eq!(additions, 1);
    assert!(error.to_string().contains("did not expose"));
}

#[test]
fn rejects_saved_identity_and_fixed_installations_as_ready_registrations() {
    let table =
        |source: &str| source.parse::<toml::Table>().expect("TOML")["mcp_servers"]["cccc"].clone();
    assert!(matches(&table(CURRENT)));
    for extra in [
        "env={CCCC_HOME='/old'}",
        "env={CCCC_MCP_TOOL_PROFILE='full'}",
        "env={Path='/old'}",
        "enabled=false",
        "url='https://example.test/mcp'",
    ] {
        assert!(!matches(&table(&format!("{CURRENT}{extra}\n"))), "{extra}");
    }
    assert!(!matches(&table(
        &CURRENT.replace(MCP_COMMAND, "/fixed/cccc")
    )));
    assert!(matches(&table(&format!("{CURRENT}env={{EXTRA='kept'}}"))));
}

fn effective_entry() -> Value {
    json!({"name":"cccc","command":"/current/cccc","args":["mcp"],"enabled":true,"scope":"user"})
}

#[test]
fn rejects_effective_argument_and_identity_overrides_without_rewriting_configuration() {
    let temp = tempfile::tempdir().expect("tempdir");
    let config = temp.path().join("config.toml");
    for (field, value) in [
        ("args", json!(["--help"])),
        ("env", json!({"CCCC_ACTOR_ID":"private-fixture-value"})),
        ("env", json!({"CCCC_HOME":"/other-instance"})),
        ("env", json!({"CCCC_MCP_TOOL_PROFILE":"full"})),
        ("env", json!({"CCCC_VOICE_ORIGIN":"other-call"})),
        ("env", json!({"PATH":"/old-cli"})),
        ("command", json!("/other/cccc")),
        ("enabled", json!(false)),
    ] {
        std::fs::write(&config, CURRENT).expect("base config");
        let mut effective = effective_entry();
        effective[field] = value;
        let error = ensure_entry(&config, Path::new("/current/cccc"), |args| match args {
            ["inspect", "--json"] => Ok(report(&config, "/current/cccc")),
            ["mcp", "list", "--json"] => {
                Ok(serde_json::to_vec(&json!([effective])).expect("effective report"))
            }
            _ => panic!("effective overrides must not trigger a config rewrite"),
        })
        .expect_err("effective entry contradicts the ready base table");
        assert!(error.to_string().contains("effective MCP"));
        assert!(!error.to_string().contains("private-fixture-value"));
        assert_eq!(
            std::fs::read_to_string(&config).expect("preserved config"),
            CURRENT
        );
    }
}

#[test]
fn rejects_policy_denial_from_either_native_report_without_echoing_it() {
    let temp = tempfile::tempdir().expect("tempdir");
    let config = temp.path().join("config.toml");
    std::fs::write(&config, CURRENT).expect("config");
    for discovery_blocked in [true, false] {
        let mut inspected: Value =
            serde_json::from_slice(&report(&config, "/current/cccc")).expect("inspect report");
        let mut effective = effective_entry();
        if discovery_blocked {
            inspected["mcpServers"][0]["disabledReason"] = json!("private-fixture-value");
        } else {
            effective["blocked_reason"] = json!("private-fixture-value");
        }
        let error = ensure_entry(&config, Path::new("/current/cccc"), |args| match args {
            ["inspect", "--json"] => Ok(serde_json::to_vec(&inspected).expect("inspect report")),
            ["mcp", "list", "--json"] => {
                assert!(
                    !discovery_blocked,
                    "discovery denial should stop immediately"
                );
                Ok(serde_json::to_vec(&json!([effective])).expect("effective report"))
            }
            _ => panic!("native policy must not trigger a config rewrite"),
        })
        .expect_err("native policy blocks the registered server");
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert!(!error.to_string().contains("private-fixture-value"));
    }
    assert_eq!(
        std::fs::read_to_string(config).expect("preserved config"),
        CURRENT
    );
}

#[test]
fn refuses_missing_or_invalid_effective_reports() {
    let temp = tempfile::tempdir().expect("tempdir");
    let config = temp.path().join("config.toml");
    std::fs::write(&config, CURRENT).expect("config");
    for effective in [
        json!({}),
        json!([]),
        json!([{"name":"other"}]),
        json!([{"name":"cccc"}]),
    ] {
        ensure_entry(&config, Path::new("/current/cccc"), |args| match args {
            ["inspect", "--json"] => Ok(report(&config, "/current/cccc")),
            ["mcp", "list", "--json"] => Ok(serde_json::to_vec(&effective).expect("report")),
            _ => panic!("invalid report must not trigger a config rewrite"),
        })
        .expect_err("discovery alone does not establish readiness");
    }
}
