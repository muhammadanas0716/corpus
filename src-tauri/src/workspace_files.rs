use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;

#[derive(Serialize)]
pub struct WorkspacePath {
    path: PathBuf,
    name: String,
    directory: bool,
}

fn entry(path: PathBuf, file_type: fs::FileType) -> Option<WorkspacePath> {
    let directory = file_type.is_dir();
    let dataset = file_type.is_file()
        && path.extension().is_some_and(|extension| {
            ["csv", "tsv", "txt"]
                .iter()
                .any(|format| extension.eq_ignore_ascii_case(format))
        });
    if !directory && !dataset {
        return None;
    }
    let name = path.file_name()?.to_str()?.to_owned();
    path.to_str()?;
    Some(WorkspacePath {
        path,
        name,
        directory,
    })
}

#[tauri::command]
pub async fn workspace_paths(paths: Vec<PathBuf>) -> Result<Vec<WorkspacePath>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .into_iter()
            .filter_map(|path| {
                let path = path.canonicalize().ok()?;
                let file_type = path.metadata().ok()?.file_type();
                entry(path, file_type)
            })
            .collect()
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn workspace_children(path: PathBuf) -> Result<Vec<WorkspacePath>, String> {
    tauri::async_runtime::spawn_blocking(move || -> std::io::Result<_> {
        let mut children = Vec::new();
        for child in fs::read_dir(path)? {
            let child = child?;
            if child.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            if let Some(item) = entry(child.path(), child.file_type()?) {
                children.push(item);
            }
        }
        children.sort_unstable_by(|a, b| {
            b.directory
                .cmp(&a.directory)
                .then_with(|| a.name.cmp(&b.name))
        });
        Ok(children)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[derive(serde::Deserialize)]
pub struct WorkspaceDrag {
    name: String,
    path: Option<PathBuf>,
    children: Vec<WorkspaceDrag>,
}

#[cfg(target_os = "macos")]
impl WorkspaceDrag {
    fn copy(&self, target: &Path) -> anyhow::Result<()> {
        if let Some(source) = &self.path {
            let source = source.canonicalize()?;
            anyhow::ensure!(
                !target.starts_with(&source),
                "Cannot copy a folder into itself"
            );
            let status = std::process::Command::new("/usr/bin/ditto")
                .arg(&source)
                .arg(target)
                .status()?;
            anyhow::ensure!(status.success(), "Could not copy {}", self.name);
            return Ok(());
        }

        fs::create_dir(target)?;
        for child in &self.children {
            anyhow::ensure!(valid_name(&child.name), "Invalid filename: {}", child.name);
            let name = Path::new(&child.name);
            let mut destination = target.join(name);
            let mut suffix = 2;
            while destination.exists() {
                let stem = name.file_stem().unwrap_or_default().to_string_lossy();
                let extension = name
                    .extension()
                    .map(|ext| format!(".{}", ext.to_string_lossy()))
                    .unwrap_or_default();
                destination = target.join(format!("{stem} ({suffix}){extension}"));
                suffix += 1;
            }
            child.copy(&destination)?;
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn valid_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\\', ':', '\0'])
}

#[tauri::command]
pub fn start_workspace_drag(
    window: tauri::WebviewWindow,
    item: WorkspaceDrag,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use tauri_plugin_dragout::{DragItem, DragOptions, start_drag};
        let drag = if let Some(path) = &item.path {
            DragItem::file(path)
        } else {
            DragItem::promise(item.name.clone(), move |destination| {
                let result = (|| -> anyhow::Result<()> {
                    let parent = destination
                        .parent()
                        .ok_or_else(|| anyhow::anyhow!("Invalid copy destination"))?;
                    let staging = tempfile::Builder::new()
                        .prefix(".corpus-copy-")
                        .tempdir_in(parent)?;
                    let source = staging.path().join("folder");
                    item.copy(&source)?;
                    anyhow::ensure!(
                        !destination.exists(),
                        "A folder with this name already exists"
                    );
                    fs::rename(source, destination)?;
                    Ok(())
                })();
                result.map_err(|error| error.to_string())
            })
        };
        start_drag(
            &window,
            vec![drag],
            DragOptions {
                icon_size: Some(36.0),
                ..Default::default()
            },
        )
        .map(|_| ())
        .map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (window, item);
        Err("Dragging to Finder is available on macOS".to_owned())
    }
}
