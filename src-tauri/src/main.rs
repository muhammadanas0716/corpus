#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cells;
mod commands;
mod dataset;
mod delimited;
#[cfg(target_os = "macos")]
mod dock;
mod jobs;
mod query;
mod workspace_files;

fn main() {
    commands::run();
}

#[cfg(test)]
mod tests;
