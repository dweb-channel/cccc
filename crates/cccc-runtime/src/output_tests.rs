use super::OutputBuffer;

#[test]
#[allow(clippy::type_complexity)]
fn tail_pages_preserve_absolute_offsets_for_ascii_and_partial_utf8() {
    let cases: &[(&str, &[&[u8]], usize, &str, u64, u64)] = &[
        (
            "last ASCII chunk",
            &[b"hello", b" world"],
            5,
            "world",
            6,
            11,
        ),
        ("partial UTF-8 character", &["你".as_bytes()], 2, "??", 1, 3),
    ];
    for &(case, chunks, limit, expected, start, end) in cases {
        let mut output = OutputBuffer::default();
        for chunk in chunks {
            output.push(chunk);
        }
        let page = output.page(None, limit);
        assert_eq!(page.data, expected, "{case}");
        assert_eq!((page.start_cursor, page.end_cursor), (start, end), "{case}");
        assert_eq!(
            page.data.len() as u64,
            page.end_cursor - page.start_cursor,
            "{case}"
        );
    }
}

#[test]
#[allow(clippy::type_complexity)]
fn retained_history_tracks_absolute_cursors_across_session_origins_and_trimming() {
    let cases: &[(&str, u64, &[&[u8]], Option<usize>, &str, u64)] = &[
        ("resumed session", 42, &[b"next"], None, "next", 42),
        (
            "all chunks",
            0,
            &["prefix 你好".as_bytes(), b" suffix"],
            None,
            "prefix 你好 suffix",
            0,
        ),
        ("trimmed session", 40, &[b"0123456789"], Some(4), "6789", 46),
    ];
    for &(case, origin, chunks, trim, expected, start) in cases {
        let mut output = OutputBuffer::with_capacity_at(1024, origin);
        for chunk in chunks {
            output.push(chunk);
        }
        if let Some(keep) = trim {
            output.trim_to(keep);
        }
        let page = output.retained_page();
        assert_eq!(page.data, expected, "{case}");
        assert_eq!(page.start_cursor, start, "{case}");
        assert_eq!(page.end_cursor, start + expected.len() as u64, "{case}");
        assert_eq!(output.retained_bytes(), expected.len(), "{case}");
        assert!(!page.has_more && !page.cursor_expired, "{case}");
    }
}
