use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicU64, Ordering},
    },
};

use anyhow::{Context, Result, anyhow, ensure};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::Value;
use tauri::{
    AppHandle, Emitter, Manager,
    ipc::Channel,
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
};
use tempfile::TempDir;

use crate::{
    dataset::{
        ColumnChange, Dataset, Document, DocumentState, ImportOptions, Record, Update, View,
        WriteOptions, WriteOutcome,
    },
    jobs::{Job, Progress},
    query::Query,
    workspace_files,
};

type IpcResult<T> = Result<T, String>;

#[derive(Default)]
struct Documents(Mutex<HashMap<u64, Arc<Mutex<Dataset>>>>);

struct AppState {
    documents: Documents,
    preferences: Mutex<Connection>,
    io: Mutex<()>,
    jobs: Mutex<HashMap<String, Job>>,
    next_id: AtomicU64,
    scratch: TempDir,
}

impl AppState {
    fn open(settings: &Path) -> Result<Self> {
        fs::create_dir_all(settings)?;
        let preferences = Connection::open(settings.join("preferences.sqlite3"))?;
        preferences.execute(
            "CREATE TABLE IF NOT EXISTS preferences (id INTEGER PRIMARY KEY CHECK(id = 1), value TEXT NOT NULL)",
            [],
        )?;
        Ok(Self {
            documents: Documents::default(),
            preferences: Mutex::new(preferences),
            io: Mutex::new(()),
            jobs: Mutex::new(HashMap::new()),
            next_id: AtomicU64::new(1),
            scratch: tempfile::Builder::new().prefix("corpus-").tempdir()?,
        })
    }

    fn dataset(&self, id: u64) -> Result<Arc<Mutex<Dataset>>> {
        lock(&self.documents.0)?
            .get(&id)
            .cloned()
            .context("This dataset was closed")
    }

    fn at_path(&self, path: &Path) -> Result<Option<u64>> {
        let documents = lock(&self.documents.0)?;
        for (&id, entry) in documents.iter() {
            if lock(entry)?.path == path {
                return Ok(Some(id));
            }
        }
        Ok(None)
    }

    fn run_job<T>(
        &self,
        id: String,
        progress: Channel<Progress>,
        work: impl FnOnce(&Job) -> Result<T>,
    ) -> Result<T> {
        let job = Job::new(Some(progress));
        {
            let mut jobs = lock(&self.jobs)?;
            ensure!(!jobs.contains_key(&id), "The operation is already running");
            jobs.insert(id.clone(), job.clone());
        }
        let result = work(&job);
        lock(&self.jobs)?.remove(&id);
        result
    }
}

fn lock<T>(mutex: &Mutex<T>) -> Result<MutexGuard<'_, T>> {
    mutex
        .lock()
        .map_err(|_| anyhow!("Corpus could not access the local dataset store"))
}

async fn background<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&AppState) -> Result<T> + Send + 'static,
) -> IpcResult<T> {
    tauri::async_runtime::spawn_blocking(move || f(&app.state::<AppState>()))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
async fn open_dataset(
    app: AppHandle,
    path: String,
    options: ImportOptions,
    job_id: String,
    progress: Channel<Progress>,
) -> IpcResult<Document> {
    background(app, move |state| {
        state.run_job(job_id, progress, |job| {
            let _io = lock(&state.io)?;
            let path = PathBuf::from(path)
                .canonicalize()
                .context("Could not locate the dataset")?;
            if let Some(id) = state.at_path(&path)? {
                return Ok(lock(state.dataset(id)?.as_ref())?.document());
            }
            let id = state.next_id.fetch_add(1, Ordering::Relaxed);
            let entry = Dataset::import(id, path, options, state.scratch.path(), job)?;
            let document = entry.document();
            lock(&state.documents.0)?.insert(id, Arc::new(Mutex::new(entry)));
            Ok(document)
        })
    })
    .await
}

#[tauri::command]
async fn close_dataset(app: AppHandle, id: u64) -> IpcResult<()> {
    background(app, move |state| {
        lock(&state.documents.0)?.remove(&id);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn read_window(
    app: AppHandle,
    id: u64,
    token: i64,
    offset: i64,
    limit: i64,
    columns: Vec<usize>,
) -> IpcResult<Vec<Record>> {
    background(app, move |state| {
        lock(state.dataset(id)?.as_ref())?.page(token, offset, limit, &columns)
    })
    .await
}

#[tauri::command]
async fn read_record(app: AppHandle, id: u64, token: i64, index: i64) -> IpcResult<Record> {
    background(app, move |state| {
        lock(state.dataset(id)?.as_ref())?.record_at(token, index)
    })
    .await
}

#[tauri::command]
async fn read_cell(app: AppHandle, id: u64, row: i64, column: usize) -> IpcResult<String> {
    background(app, move |state| {
        lock(state.dataset(id)?.as_ref())?.cell(row, column)
    })
    .await
}

#[tauri::command]
async fn edit_cell(
    app: AppHandle,
    id: u64,
    row: i64,
    column: usize,
    value: String,
) -> IpcResult<DocumentState> {
    background(app, move |state| {
        lock(state.dataset(id)?.as_ref())?.edit(row, column, value)
    })
    .await
}

#[tauri::command]
async fn history(app: AppHandle, id: u64, redo: bool) -> IpcResult<Update> {
    background(app, move |state| {
        lock(state.dataset(id)?.as_ref())?.undo_redo(redo)
    })
    .await
}

#[tauri::command]
async fn change_columns(app: AppHandle, id: u64, change: ColumnChange) -> IpcResult<Update> {
    background(app, move |state| {
        lock(state.dataset(id)?.as_ref())?.change_columns(change)
    })
    .await
}

#[tauri::command]
async fn preview_column(app: AppHandle, id: u64, column_id: usize) -> IpcResult<Vec<String>> {
    background(app, move |state| {
        lock(state.dataset(id)?.as_ref())?.preview_column(column_id)
    })
    .await
}

#[tauri::command]
async fn update_view(
    app: AppHandle,
    id: u64,
    query: Query,
    job_id: String,
    progress: Channel<Progress>,
) -> IpcResult<View> {
    background(app, move |state| {
        state.run_job(job_id, progress, |job| {
            lock(state.dataset(id)?.as_ref())?.query(query, job)
        })
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteRequest {
    path: Option<String>,
    token: Option<i64>,
    save: bool,
    accept_formulas: bool,
}

#[tauri::command]
async fn write_dataset(
    app: AppHandle,
    id: u64,
    request: WriteRequest,
    job_id: String,
    progress: Channel<Progress>,
) -> IpcResult<WriteOutcome> {
    background(app, move |state| {
        state.run_job(job_id, progress, |job| {
            let _io = lock(&state.io)?;
            let entry = state.dataset(id)?;
            let target = match request.path {
                Some(path) => resolve_target(Path::new(&path))?,
                None => lock(&entry)?.path.clone(),
            };
            ensure!(
                state.at_path(&target)?.is_none_or(|open| open == id),
                "The destination is another open dataset"
            );
            let options = WriteOptions {
                target: &target,
                view: request.token,
                save: request.save,
                accept_formulas: request.accept_formulas,
            };
            lock(&entry)?.write(options, job)
        })
    })
    .await
}

fn resolve_target(path: &Path) -> Result<PathBuf> {
    if path.exists() {
        return Ok(path.canonicalize()?);
    }
    let name = path
        .file_name()
        .context("The destination needs a filename")?;
    let parent = path
        .parent()
        .context("The destination needs a folder")?
        .canonicalize()?;
    Ok(parent.join(name))
}

#[tauri::command]
fn cancel_job(state: tauri::State<'_, AppState>, job_id: String) -> IpcResult<()> {
    let jobs = lock(&state.jobs).map_err(|error| error.to_string())?;
    if let Some(job) = jobs.get(&job_id) {
        job.cancel();
    }
    Ok(())
}

#[tauri::command]
async fn load_preferences(app: AppHandle) -> IpcResult<Option<Value>> {
    background(app, |state| {
        let connection = lock(&state.preferences)?;
        let json: Option<String> = connection
            .query_row("SELECT value FROM preferences WHERE id = 1", [], |row| {
                row.get(0)
            })
            .optional()?;
        Ok(json.map(|text| serde_json::from_str(&text)).transpose()?)
    })
    .await
}

#[tauri::command]
async fn save_preferences(app: AppHandle, value: Value) -> IpcResult<()> {
    background(app, move |state| {
        lock(&state.preferences)?.execute(
            "INSERT INTO preferences (id, value) VALUES (1, ?1)
             ON CONFLICT(id) DO UPDATE SET value = excluded.value",
            params![serde_json::to_string(&value)?],
        )?;
        Ok(())
    })
    .await
}

struct DatasetMenu {
    actions: Vec<MenuItem<tauri::Wry>>,
    jump: MenuItem<tauri::Wry>,
}

#[tauri::command]
fn set_dataset_menu(
    menu: tauri::State<'_, DatasetMenu>,
    available: bool,
    has_records: bool,
) -> IpcResult<()> {
    for item in &menu.actions {
        item.set_enabled(available)
            .map_err(|error| error.to_string())?;
    }
    menu.jump
        .set_enabled(available && has_records)
        .map_err(|error| error.to_string())
}

fn setup_menu(app: &AppHandle) -> tauri::Result<()> {
    let item = |id, text, shortcut| MenuItem::with_id(app, id, text, true, Some(shortcut));
    let settings = item("settings", "Settings…", "CmdOrCtrl+,")?;
    let quit = item("quit", "Quit Corpus", "CmdOrCtrl+Q")?;
    let open = item("open", "Open…", "CmdOrCtrl+O")?;
    let import = item("import", "Open with Import Options…", "CmdOrCtrl+Alt+O")?;
    let save = item("save", "Save", "CmdOrCtrl+S")?;
    let save_as = item("save-as", "Save As…", "CmdOrCtrl+Shift+S")?;
    let export = item("export", "Export View…", "CmdOrCtrl+Shift+E")?;
    let close = item("close", "Close Dataset", "CmdOrCtrl+W")?;
    let sidebar = item("sidebar", "Toggle Sidebar", "CmdOrCtrl+B")?;
    let inspector = item("inspector", "Toggle Record Inspector", "CmdOrCtrl+Shift+I")?;
    let find = item("find", "Find Rows…", "CmdOrCtrl+F")?;
    let filter = item("filter", "Filter Rows…", "CmdOrCtrl+Shift+F")?;
    let columns = MenuItem::with_id(app, "columns", "Manage Columns…", true, None::<&str>)?;
    let jump = item("jump", "Go to Record…", "CmdOrCtrl+G")?;
    let refresh = MenuItem::with_id(app, "refresh", "Refresh View", true, None::<&str>)?;
    let reset = MenuItem::with_id(
        app,
        "reset",
        "Reset Search, Filter and Sort",
        true,
        None::<&str>,
    )?;
    let shortcuts = MenuItem::with_id(app, "shortcuts", "Keyboard Shortcuts…", true, None::<&str>)?;
    let updates = MenuItem::with_id(
        app,
        "check-updates",
        "Check for Updates…",
        true,
        None::<&str>,
    )?;
    let project = MenuItem::with_id(
        app,
        "project",
        "Copy GitHub Project Link",
        true,
        None::<&str>,
    )?;
    let support = MenuItem::with_id(app, "support", "Copy Support Email", true, None::<&str>)?;
    let app_menu = Submenu::with_items(
        app,
        "Corpus",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("About Corpus"), None)?,
            &PredefinedMenuItem::separator(app)?,
            &settings,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &quit,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &open,
            &import,
            &PredefinedMenuItem::separator(app)?,
            &save,
            &save_as,
            &export,
            &PredefinedMenuItem::separator(app)?,
            &close,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let view = Submenu::with_items(app, "View", true, &[&sidebar, &inspector])?;
    let dataset = Submenu::with_items(
        app,
        "Dataset",
        true,
        &[
            &find,
            &filter,
            &jump,
            &PredefinedMenuItem::separator(app)?,
            &columns,
            &PredefinedMenuItem::separator(app)?,
            &refresh,
            &reset,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, Some("Zoom"))?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;
    let help = Submenu::with_items(
        app,
        "Help",
        true,
        &[&updates, &shortcuts, &project, &support],
    )?;
    app.set_menu(Menu::with_items(
        app,
        &[&app_menu, &file, &edit, &view, &dataset, &window, &help],
    )?)?;
    #[cfg(target_os = "macos")]
    {
        window.set_as_windows_menu_for_nsapp()?;
        help.set_as_help_menu_for_nsapp()?;
    }
    let actions = vec![
        find, filter, columns, refresh, reset, save, save_as, export, close, inspector,
    ];
    for item in actions.iter().chain(std::iter::once(&jump)) {
        item.set_enabled(false)?;
    }
    app.manage(DatasetMenu { actions, jump });
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .setup(|app| {
            let settings = app.path().app_data_dir()?;
            app.manage(AppState::open(&settings)?);
            setup_menu(app.handle())?;
            #[cfg(target_os = "macos")]
            {
                app.handle().plugin(tauri_plugin_dragout::init())?;
                crate::dock::show_book()?;
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            let _ = app.emit("corpus-menu", event.id().as_ref());
        })
        .invoke_handler(tauri::generate_handler![
            open_dataset,
            close_dataset,
            read_window,
            read_record,
            read_cell,
            edit_cell,
            history,
            change_columns,
            preview_column,
            update_view,
            write_dataset,
            cancel_job,
            load_preferences,
            save_preferences,
            set_dataset_menu,
            workspace_files::workspace_paths,
            workspace_files::workspace_children,
            workspace_files::start_workspace_drag
        ])
        .run(tauri::generate_context!())
        .expect("could not launch Corpus");
}
