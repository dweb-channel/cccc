use super::{
    PROMPT,
    homes::{Homes, output, paste, progress},
};

#[tokio::test]
async fn private_input_stays_local() {
    let f = Homes::new();
    let (ok, text) = output(f.command(&["--help"]), &[]).await;
    assert!(
        ok && text
            .lines()
            .any(|line| line.trim_start().starts_with("connect "))
    );
    assert!(
        !text
            .lines()
            .any(|line| line.trim_start().starts_with("join "))
    );
    let (ok, text) = output(f.command(&["connect"]), &[]).await;
    assert!(!ok && text.contains("--ticket-stdin"));
    for input in ["", "private-input", &"x".repeat(16 * 1024)] {
        let mut child = f.command(&["connect", "--ticket-stdin", "--runtime", "codex"]);
        progress(&mut child, PROMPT, &["private-input"]).await;
        if !input.is_empty() {
            paste(&mut child, input).await;
        }
        let (ok, text) = output(child, &["private-input"]).await;
        assert!(!ok && text.contains("Invalid or missing session-node pairing ticket"));
    }
    assert!(
        !f.node.root().exists(),
        "invalid input must not create an identity or configure a runtime"
    );
}
