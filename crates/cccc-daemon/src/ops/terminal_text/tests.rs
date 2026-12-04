use super::render;

#[test]
fn a_redrawn_unicode_screen_has_no_control_sequences_in_either_view() {
    let raw = concat!(
        "\x1b[2J\x1b[1;1Hold frame\x1b[1;1H\x1b[2KWorking",
        "\x1b[49m\x1b]0;⠴ wechat-agent\x07\r\n",
        "old\rnew\r\n",
        "你好\x1b[3;5HX\r\nready\r\nready",
    );
    assert_eq!(render(raw, false), "Working\nnew\n你好X\nready\nready");
    assert_eq!(render(raw, true), "Working\nnew\n你好X\nready");
}
