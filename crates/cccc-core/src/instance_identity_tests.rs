use super::*;

#[test]
fn corrupt_identity_is_preserved_and_never_silently_replaced() {
    let temp = tempfile::tempdir().expect("tempdir");
    let home = HomeLayout::from_path(temp.path().join("home")).expect("home");
    InstanceIdentity::load_or_create(&home).expect("identity");
    let path = home.root().join("group_bridge_identity_key.yaml");
    for invalid in [
        "private_key: invalid",
        "private_key: ''",
        "[broken yaml",
        "{}",
    ] {
        std::fs::write(&path, invalid).expect("fixture operation");
        assert!(InstanceIdentity::load_or_create(&home).is_err());
        assert_eq!(
            std::fs::read_to_string(&path).expect("fixture operation"),
            invalid
        );
    }
}
