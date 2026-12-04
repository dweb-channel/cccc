use super::*;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use std::sync::Arc;

/// A subscription to `endpoint` with keys a browser could have made.
fn subscription(endpoint: &str, key: &VapidKey) -> Subscription {
    use aws_lc_rs::agreement::{ECDH_P256, PrivateKey};
    use base64::Engine;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let browser = PrivateKey::generate(&ECDH_P256).expect("browser");
    Subscription {
        endpoint: endpoint.into(),
        binding: "b".into(),
        p256dh: URL_SAFE_NO_PAD.encode(browser.compute_public_key().expect("public").as_ref()),
        auth: URL_SAFE_NO_PAD.encode([3_u8; 16]),
        application_server_key: key.public_key().into(),
        owner: super::super::store::Owner::Local,
        level: Default::default(),
        origin: "https://cccc.example".into(),
        created_at: String::new(),
        updated_at: String::new(),
        since: Default::default(),
    }
}

/// A push service on loopback that answers `answers` in turn, repeating the
/// last, and records the Authorization header of each request.
async fn answering(answers: Vec<StatusCode>) -> (Url, Arc<std::sync::Mutex<Vec<String>>>) {
    let seen: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
    let record = Arc::clone(&seen);
    let app = axum::Router::new().route(
        "/push",
        post(move |headers: HeaderMap| {
            let record = Arc::clone(&record);
            let answers = answers.clone();
            async move {
                let mut seen = record.lock().expect("seen");
                seen.push(
                    headers
                        .get("authorization")
                        .and_then(|value| value.to_str().ok())
                        .unwrap_or_default()
                        .to_owned(),
                );
                answers[(seen.len() - 1).min(answers.len() - 1)]
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("listener");
    let address = listener.local_addr().expect("address");
    tokio::spawn(async move {
        axum::serve(listener, app).await.expect("push service");
    });
    (
        Url::parse(&format!("http://{address}/push")).expect("url"),
        seen,
    )
}

#[tokio::test]
async fn a_rejected_token_is_not_reused_and_a_fresh_one_is_tried_once() {
    let key = VapidKey::from_pkcs8(&VapidKey::generate_pkcs8().expect("generate")).expect("key");
    let stale = format!("vapid t=stale, k={}", key.public_key());
    for (answers, expected, tries) in [
        (
            vec![StatusCode::UNAUTHORIZED, StatusCode::CREATED],
            Outcome::Accepted,
            2,
        ),
        (vec![StatusCode::FORBIDDEN], Outcome::Refused, 2),
        (vec![StatusCode::BAD_REQUEST], Outcome::Refused, 1),
    ] {
        let (url, seen) = answering(answers.clone()).await;
        let mut sender = Sender::new().expect("sender");
        let subscription = subscription("https://fcm.googleapis.com/fcm/send/x", &key);
        sender
            .stand_ins
            .insert(subscription.endpoint.clone(), url.clone());
        // A token cached from before, as one signed while the clock was wrong.
        sender.tokens.lock().expect("tokens").insert(
            "https://fcm.googleapis.com".into(),
            (stale.clone(), u64::MAX),
        );
        let outcome = sender.send(&key, &subscription, b"{}").await;
        assert_eq!(outcome, expected, "{answers:?}");
        let seen = seen.lock().expect("seen").clone();
        assert_eq!(seen.len(), tries, "{answers:?}");
        assert_eq!(seen[0], stale);
        if tries == 2 {
            assert_ne!(seen[1], stale);
            assert!(seen[1].ends_with(key.public_key()));
        }
    }
}
