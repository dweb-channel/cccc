/// Unix socket fixtures need a short, private root even when macOS TMPDIR is long.
/// Keep this choice local to the fixture rather than mutating process-wide TMPDIR.
pub(super) fn tempdir() -> tempfile::TempDir {
    tempfile::Builder::new()
        .prefix("cccc-grok-")
        .tempdir_in("/tmp")
        .expect("short Grok socket fixture directory")
}
