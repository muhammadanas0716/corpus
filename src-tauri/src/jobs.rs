use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use anyhow::{Result, ensure};
use serde::Serialize;
use tauri::ipc::Channel;

#[derive(Clone)]
pub struct Job {
    cancel: Arc<AtomicBool>,
    channel: Option<Channel<Progress>>,
}

#[derive(Clone, Serialize)]
pub struct Progress {
    pub label: &'static str,
    pub completed: Option<u64>,
    pub total: Option<u64>,
}

impl Job {
    pub fn new(channel: Option<Channel<Progress>>) -> Self {
        Self {
            cancel: Arc::new(AtomicBool::new(false)),
            channel,
        }
    }

    pub fn cancel(&self) {
        self.cancel.store(true, Ordering::Relaxed);
    }

    pub fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    pub fn check(&self) -> Result<()> {
        ensure!(!self.cancelled(), "Operation cancelled");
        Ok(())
    }

    pub fn report(&self, label: &'static str, completed: Option<u64>, total: Option<u64>) {
        if let Some(channel) = &self.channel {
            let _ = channel.send(Progress {
                label,
                completed,
                total,
            });
        }
    }
}
