use cccc_core::{HomeLayout, voice_recording_lease};

pub(super) struct LeaseGuard {
    pub home: HomeLayout,
    pub group: String,
    pub owner: String,
    pub lease_id: String,
}
impl Drop for LeaseGuard {
    fn drop(&mut self) {
        if let Err(error) =
            voice_recording_lease::release(&self.home, &self.group, &self.owner, &self.lease_id)
        {
            tracing::warn!(code = error.code, "external ASR lease release failed");
        }
    }
}
