use super::*;

fn args(offline: bool) -> UpdateArgs {
    UpdateArgs {
        channel: Some(ReleaseChannelArg::Stable),
        check: true,
        offline,
        self_check: false,
        installer_check: false,
        resume: None,
        recover: None,
    }
}

#[tokio::test]
async fn check_queries_metadata_for_every_owner_without_changing_the_installation() {
    for marker in [
        None,
        Some("standalone-v1"),
        Some("pip-v1"),
        Some("foreign-v1"),
    ] {
        let temp = tempfile::tempdir().expect("tempdir");
        let executable = temp.path().join("cccc");
        std::fs::write(&executable, b"fixture executable").expect("executable");
        let marker_path = temp.path().join(INSTALL_MARKER);
        if let Some(marker) = marker {
            std::fs::write(&marker_path, marker).expect("marker");
        }
        let mut queried = false;
        let mut output = Vec::new();
        report(&mut output, &executable, "1.2.3", &args(false), async {
            queried = true;
            Ok("1.2.4".into())
        })
        .await
        .expect("check");
        let output = String::from_utf8(output).expect("text");
        assert!(
            queried,
            "every installation can check without gaining write ownership"
        );
        assert!(output.contains("Current version: 1.2.3"));
        assert!(output.contains("Latest stable version: 1.2.4"));
        if platform_requirement(
            std::env::consts::OS,
            std::env::consts::ARCH,
            cfg!(target_env = "musl"),
        )
        .0
        {
            assert!(output.contains("newer release available"));
            // The marker of the retired PyPI package is no longer an owner CCCC knows: it
            // is offered neither a pip command nor the standalone updater.
            if marker == Some("pip-v1") {
                assert!(output.contains("Installation: unrecognized ownership marker"));
                assert!(!output.contains("pip"));
                assert!(!output.contains("Next step: cccc update"));
            }
        }
        assert_eq!(
            std::fs::read(&executable).expect("executable"),
            b"fixture executable"
        );
        assert_eq!(
            std::fs::read_to_string(&marker_path).ok().as_deref(),
            marker
        );
        assert_eq!(
            std::fs::read_dir(temp.path()).expect("directory").count(),
            1 + usize::from(marker.is_some())
        );
        assert_eq!(
            standalone_install_dir(&executable).is_ok(),
            marker == Some("standalone-v1")
        );
    }
}

#[test]
fn unsupported_builds_get_the_actual_migration_boundary() {
    assert!(!platform_requirement("linux", "aarch64", false).0);
    assert!(!platform_requirement("windows", "aarch64", false).0);
    assert!(
        platform_requirement("linux", "x86_64", true)
            .1
            .contains("musl/Alpine")
    );
    assert!(
        platform_requirement("macos", "x86_64", false)
            .1
            .contains("v0.4.37")
    );
    assert!(
        platform_requirement("linux", "x86_64", false)
            .1
            .contains("glibc 2.28")
    );
}
