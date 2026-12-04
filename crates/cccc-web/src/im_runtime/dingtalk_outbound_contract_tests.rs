use super::*;

#[test]
fn openapi_response_requires_explicit_complete_success() {
    assert!(
        validate_openapi_response(StatusCode::OK, br#"{"processQueryKey":"accepted"}"#).is_ok()
    );
    assert!(
        validate_openapi_response(
            StatusCode::OK,
            br#"{"sendResults":[{"success":true},{"status":"SUCCESS"}]}"#
        )
        .is_ok()
    );
    for (status, body) in [
        (
            StatusCode::UNAUTHORIZED,
            br#"{"message":"unauthorized"}"#.as_slice(),
        ),
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            b"upstream failed".as_slice(),
        ),
        (StatusCode::OK, b"not-json".as_slice()),
        (StatusCode::OK, br#"{}"#.as_slice()),
        (StatusCode::OK, br#"{"processQueryKey":""}"#.as_slice()),
        (StatusCode::OK, br#"{"sendResults":[]}"#.as_slice()),
        (
            StatusCode::OK,
            br#"{"sendResults":[{"success":false}]}"#.as_slice(),
        ),
        (
            StatusCode::OK,
            br#"{"sendResults":[{"success":true},{"status":"FAILED"}]}"#.as_slice(),
        ),
        (
            StatusCode::OK,
            br#"{"sendResults":[{"success":true,"code":500,"status":"FAILED"}]}"#.as_slice(),
        ),
    ] {
        assert!(validate_openapi_response(status, body).is_err());
    }
}

#[test]
fn loaded_bytes_are_checked_again_after_read() {
    assert!(validate_loaded_size(&vec![0; MAX_ATTACHMENT_BYTES as usize]).is_ok());
    assert!(validate_loaded_size(&vec![0; MAX_ATTACHMENT_BYTES as usize + 1]).is_err());
}
