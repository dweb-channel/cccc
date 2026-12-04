//! Per-connection retry deadlines; a failed peer never delays another connection.
//! Inspired by the capped, jittered backoff in [iroh's relay actor].
//!
//! [iroh's relay actor]: https://github.com/n0-computer/iroh/blob/a5e39c44d3d6dfaaff30b7292126e06ea0ab7a21/iroh/src/socket/transports/relay/actor.rs#L330-L399
use std::time::Duration;
use tokio::time::Instant;

#[derive(Default)]
pub(super) struct RetryState {
    failures: u32,
    next: Option<Instant>,
}

impl RetryState {
    pub(super) fn ready(&self, now: Instant) -> bool {
        self.next.is_none_or(|next| now >= next)
    }

    pub(super) fn connected(&mut self) {
        self.failures = 0;
        self.next = None;
    }

    pub(super) fn completed(&mut self, now: Instant, success: bool, awaiting_expired: bool) {
        let delay = if success {
            self.connected();
            Duration::from_secs(5)
        } else {
            let ceiling = (5_000_u64 << self.failures.min(4)).min(60_000);
            self.failures = self.failures.saturating_add(1);
            // Equal jitter keeps a non-zero floor while spreading retries, including at the cap.
            let half = ceiling / 2;
            let jitter = (uuid::Uuid::new_v4().as_u128() % u128::from(half + 1)) as u64;
            Duration::from_millis(half + jitter)
        };
        // Only the receiver can confirm whether approval preceded the invitation deadline.
        let delay = if awaiting_expired {
            delay.max(Duration::from_secs(60))
        } else {
            delay
        };
        self.next = Some(now + delay);
    }
}
