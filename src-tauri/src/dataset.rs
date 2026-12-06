use std::{
    fs::{self, Metadata},
    io::Write,
    path::{Path, PathBuf},
    time::SystemTime,
};

use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use tempfile::{NamedTempFile, TempPath};

use crate::{
    cells::{self, Cell},
    delimited::{BOM, Delimiter, Dialect, first_record},
    jobs::Job,
    query::Query,
};

const RAW_ROWS: &str = "SELECT id, cells FROM records";
const MATCHED_ROWS: &str =
    "SELECT records.id, records.cells FROM matches JOIN records ON records.id = matches.id";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOptions {
    pub delimiter: Option<Delimiter>,
    pub headers: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub id: u64,
    pub path: String,
    pub name: String,
    pub columns: Vec<String>,
    pub column_ids: Vec<usize>,
    pub rows: i64,
    pub bytes: u64,
    pub bom: bool,
    pub delimiter: Delimiter,
    pub headers: bool,
    pub state: DocumentState,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentState {
    pub revision: i64,
    pub dirty: bool,
    pub can_undo: bool,
    pub can_redo: bool,
}

#[derive(Clone, Copy, Serialize)]
pub struct View {
    pub token: i64,
    pub count: i64,
}

#[derive(Serialize)]
pub struct Record {
    pub id: i64,
    pub cells: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Column {
    id: usize,
    name: String,
}

#[derive(Serialize, Deserialize)]
enum Change {
    Cell {
        row: i64,
        column: usize,
        before: String,
        after: String,
    },
    Columns {
        before: Vec<Column>,
        after: Vec<Column>,
    },
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ColumnChange {
    Add { name: String },
    Delete { column_id: usize },
}

#[derive(Serialize)]
pub struct Update {
    pub document: Document,
    pub view: View,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WriteOutcome {
    Written { document: Box<Document>, rows: i64 },
    Formula { row: i64, column: usize },
}

pub struct WriteOptions<'a> {
    pub target: &'a Path,
    pub view: Option<i64>,
    pub accept_formulas: bool,
    pub save: bool,
}

#[derive(PartialEq, Eq)]
struct Stamp {
    len: u64,
    modified: SystemTime,
    #[cfg(unix)]
    inode: (u64, u64),
}

impl Stamp {
    fn read(path: &Path) -> Result<Self> {
        Self::from_metadata(
            fs::metadata(path).with_context(|| format!("Cannot access {}", path.display()))?,
        )
    }

    fn from_metadata(metadata: Metadata) -> Result<Self> {
        ensure!(
            metadata.is_file(),
            "The selected path is not a regular file"
        );
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Ok(Self {
            len: metadata.len(),
            modified: metadata.modified()?,
            #[cfg(unix)]
            inode: (metadata.dev(), metadata.ino()),
        })
    }
}

pub struct Dataset {
    conn: Connection,
    _storage: TempPath,
    pub path: PathBuf,
    id: u64,
    stamp: Stamp,
    dialect: Dialect,
    columns: Vec<Column>,
    next_column: usize,
    rows: i64,
    view: View,
    materialized: bool,
    cursor: i64,
    history_len: i64,
    revision: i64,
    next_revision: i64,
    saved_revision: i64,
}

impl Dataset {
    pub fn import(
        id: u64,
        path: PathBuf,
        options: ImportOptions,
        scratch: &Path,
        job: &Job,
    ) -> Result<Self> {
        job.check()?;
        let stamp = Stamp::read(&path)?;
        let (dialect, mut reader) = Dialect::open(&path, options.delimiter, options.headers, job)?;
        let mut record = first_record(&mut reader)?;
        let columns = record
            .iter()
            .enumerate()
            .map(|(id, header)| Column {
                id,
                name: if options.headers {
                    header.to_owned()
                } else {
                    format!("Column {}", id + 1)
                },
            })
            .collect();
        let next_column = record.len();

        let storage = NamedTempFile::new_in(scratch)?.into_temp_path();
        let mut conn = Connection::open(&storage)?;
        conn.execute_batch(
            "PRAGMA temp_store=FILE;
             PRAGMA cache_size=-8192;
             PRAGMA synchronous=OFF;
             CREATE TABLE records (id INTEGER PRIMARY KEY, cells TEXT NOT NULL);
             CREATE TABLE matches (pos INTEGER PRIMARY KEY, id INTEGER NOT NULL);
             CREATE TABLE history (
                seq INTEGER PRIMARY KEY, change TEXT NOT NULL,
                from_revision INTEGER NOT NULL, to_revision INTEGER NOT NULL
             );",
        )?;

        let transaction = conn.transaction()?;
        let mut insert = transaction.prepare_cached("INSERT INTO records (cells) VALUES (?1)")?;
        let mut rows = 0;
        if !options.headers {
            insert.execute(params![serde_json::to_string(
                &record.iter().collect::<Vec<_>>()
            )?])?;
            rows = 1;
        }
        job.report("Opening dataset", Some(0), Some(stamp.len));
        while reader
            .read_record(&mut record)
            .context("Could not parse the dataset")?
        {
            insert.execute(params![serde_json::to_string(
                &record.iter().collect::<Vec<_>>()
            )?])?;
            rows += 1;
            if rows % 4096 == 0 {
                job.check()?;
                job.report(
                    "Opening dataset",
                    Some(reader.position().byte()),
                    Some(stamp.len),
                );
            }
        }
        drop(insert);
        job.check()?;
        ensure!(
            stamp == Stamp::read(&path)?,
            "The file changed during import. Open it again."
        );
        transaction.commit()?;
        Ok(Self {
            conn,
            _storage: storage,
            path,
            id,
            stamp,
            dialect,
            columns,
            next_column,
            rows,
            view: View {
                token: 0,
                count: rows,
            },
            materialized: false,
            cursor: 0,
            history_len: 0,
            revision: 0,
            next_revision: 0,
            saved_revision: 0,
        })
    }

    pub fn document(&self) -> Document {
        Document {
            id: self.id,
            path: self.path.to_string_lossy().into_owned(),
            name: self
                .path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            columns: self
                .columns
                .iter()
                .map(|column| column.name.clone())
                .collect(),
            column_ids: self.column_ids(),
            rows: self.rows,
            bytes: self.stamp.len,
            bom: self.dialect.bom,
            delimiter: self.dialect.delimiter,
            headers: self.dialect.headers,
            state: self.state(),
        }
    }

    fn column_ids(&self) -> Vec<usize> {
        self.columns.iter().map(|column| column.id).collect()
    }

    fn update(&self) -> Update {
        Update {
            document: self.document(),
            view: self.view,
        }
    }

    fn set_columns(&mut self, columns: Vec<Column>) {
        self.columns = columns;
        self.materialized = false;
        self.view = View {
            token: self.view.token + 1,
            count: self.rows,
        };
    }

    pub fn state(&self) -> DocumentState {
        DocumentState {
            revision: self.revision,
            dirty: self.revision != self.saved_revision,
            can_undo: self.cursor > 0,
            can_redo: self.cursor < self.history_len,
        }
    }

    pub fn query(&mut self, query: Query, job: &Job) -> Result<View> {
        job.check()?;
        let materialized = !query.is_default();
        let count = if materialized {
            job.report("Updating view", None, None);
            let columns = self.column_ids();
            query.materialize(&mut self.conn, columns, job)?
        } else {
            self.rows
        };
        self.materialized = materialized;
        self.view = View {
            token: self.view.token + 1,
            count,
        };
        Ok(self.view)
    }

    pub fn page(
        &self,
        token: i64,
        offset: i64,
        limit: i64,
        columns: &[usize],
    ) -> Result<Vec<Record>> {
        ensure!(token == self.view.token, "The dataset view has changed");
        ensure!(
            (0..=128).contains(&limit) && offset >= 0 && columns.len() <= 128,
            "Grid window is too large"
        );
        ensure!(
            columns.iter().all(|&column| column < self.columns.len()),
            "Invalid grid column"
        );
        self.read_window(offset, limit, |id, row| {
            Ok(Record {
                id,
                cells: columns
                    .iter()
                    .map(|&column| preview(cells::get(&row, self.columns[column].id)))
                    .collect(),
            })
        })
    }

    pub fn record_at(&self, token: i64, index: i64) -> Result<Record> {
        ensure!(
            (0..self.view.count).contains(&index),
            "The selected row is outside the current view"
        );
        ensure!(token == self.view.token, "The dataset view has changed");
        self.read_window(index, 1, |id, cells| {
            Ok(Record {
                id,
                cells: self
                    .columns
                    .iter()
                    .map(|column| cells::get(&cells, column.id).to_owned())
                    .collect(),
            })
        })?
        .pop()
        .context("The selected row is outside the current view")
    }

    fn read_window<T>(
        &self,
        offset: i64,
        limit: i64,
        mut map: impl FnMut(i64, Vec<Cell<'_>>) -> Result<T>,
    ) -> Result<Vec<T>> {
        let sql = if self.materialized {
            format!("{MATCHED_ROWS} WHERE matches.pos > ?1 ORDER BY matches.pos LIMIT ?2")
        } else {
            format!("{RAW_ROWS} WHERE id > ?1 ORDER BY id LIMIT ?2")
        };
        let mut statement = self.conn.prepare_cached(&sql)?;
        let mut records = statement.query(params![offset, limit])?;
        let mut output = Vec::new();
        while let Some(row) = records.next()? {
            let text = row.get_ref(1)?.as_str()?;
            output.push(map(row.get(0)?, serde_json::from_str(text)?)?);
        }
        Ok(output)
    }

    pub fn cell(&self, id: i64, column: usize) -> Result<String> {
        let physical = self.columns.get(column).context("Invalid cell column")?.id;
        Ok(read_cells(&self.conn, id)?
            .into_iter()
            .nth(physical)
            .unwrap_or_default())
    }

    pub fn preview_column(&self, column_id: usize) -> Result<Vec<String>> {
        ensure!(
            self.columns.iter().any(|column| column.id == column_id),
            "Invalid column"
        );
        let mut statement = self
            .conn
            .prepare_cached("SELECT cells FROM records ORDER BY id LIMIT 3")?;
        let mut records = statement.query([])?;
        let mut examples = Vec::new();
        while let Some(row) = records.next()? {
            let cells: Vec<Cell<'_>> = serde_json::from_str(row.get_ref(0)?.as_str()?)?;
            examples.push(preview(cells::get(&cells, column_id)));
        }
        Ok(examples)
    }

    pub fn edit(&mut self, row: i64, column: usize, after: String) -> Result<DocumentState> {
        let column = self.columns.get(column).context("Invalid cell column")?.id;
        let mut values = read_cells(&self.conn, row)?;
        let before = values.get(column).map_or("", String::as_str);
        if before == after {
            return Ok(self.state());
        }
        let change = Change::Cell {
            row,
            column,
            before: before.to_owned(),
            after,
        };
        let transaction = self.conn.transaction()?;
        if let Change::Cell { after, .. } = &change {
            set_cell(&mut values, column, after.clone());
        }
        update_cells(&transaction, row, &values)?;
        record_change(
            &transaction,
            self.cursor,
            self.revision,
            self.next_revision + 1,
            &change,
        )?;
        transaction.commit()?;
        self.advance_history();
        Ok(self.state())
    }

    pub fn change_columns(&mut self, change: ColumnChange) -> Result<Update> {
        let before = self.columns.clone();
        let mut after = before.clone();
        let mut next_column = self.next_column;
        match change {
            ColumnChange::Add { name } => {
                ensure!(!name.trim().is_empty(), "Enter a column name");
                after.push(Column {
                    id: next_column,
                    name,
                });
                next_column += 1;
            }
            ColumnChange::Delete { column_id } => {
                ensure!(
                    after.len() > 1,
                    "A CSV or TSV dataset needs at least one column"
                );
                let index = after
                    .iter()
                    .position(|column| column.id == column_id)
                    .context("Invalid column")?;
                after.remove(index);
            }
        }
        // The column layout changes immediately. Existing rows stay on disk, so undo can
        // restore deleted values and a new blank column never needs a full-table rewrite.
        let change = Change::Columns {
            before,
            after: after.clone(),
        };
        let transaction = self.conn.transaction()?;
        record_change(
            &transaction,
            self.cursor,
            self.revision,
            self.next_revision + 1,
            &change,
        )?;
        transaction.commit()?;
        self.next_column = next_column;
        self.set_columns(after);
        self.advance_history();
        Ok(self.update())
    }

    fn advance_history(&mut self) {
        self.cursor += 1;
        self.history_len = self.cursor;
        self.next_revision += 1;
        self.revision = self.next_revision;
    }

    pub fn undo_redo(&mut self, redo: bool) -> Result<Update> {
        if (redo && self.cursor == self.history_len) || (!redo && self.cursor == 0) {
            return Ok(self.update());
        }
        let (sql, seq) = if redo {
            (
                "SELECT change, to_revision FROM history WHERE seq = ?1",
                self.cursor + 1,
            )
        } else {
            (
                "SELECT change, from_revision FROM history WHERE seq = ?1",
                self.cursor,
            )
        };
        let transaction = self.conn.transaction()?;
        let (change, revision): (String, i64) =
            transaction.query_row(sql, params![seq], |row| Ok((row.get(0)?, row.get(1)?)))?;
        let columns = match serde_json::from_str(&change)? {
            Change::Cell {
                row,
                column,
                before,
                after,
            } => {
                let mut values = read_cells(&transaction, row)?;
                set_cell(&mut values, column, if redo { after } else { before });
                update_cells(&transaction, row, &values)?;
                None
            }
            Change::Columns { before, after } => Some(if redo { after } else { before }),
        };
        transaction.commit()?;
        if let Some(columns) = columns {
            self.set_columns(columns);
        }
        self.revision = revision;
        self.cursor = if redo { seq } else { seq - 1 };
        Ok(self.update())
    }

    pub fn write(&mut self, options: WriteOptions<'_>, job: &Job) -> Result<WriteOutcome> {
        job.check()?;
        let WriteOptions {
            target,
            view,
            accept_formulas,
            save,
        } = options;
        let source = target == self.path;
        ensure!(
            save || !source,
            "Export to a different file to preserve the source dataset"
        );
        if let Some(token) = view {
            ensure!(token == self.view.token, "The dataset view has changed");
        }
        let matched = view.is_some() && self.materialized;
        let total = if matched { self.view.count } else { self.rows };
        let operation = if save {
            "Saving dataset"
        } else {
            "Exporting dataset"
        };
        let mut dialect = self.dialect;
        if !source && (!save || target.extension() != self.path.extension()) {
            dialect.delimiter = Delimiter::for_path(target);
        }

        let previous = match fs::metadata(target) {
            Ok(metadata) => Some(Stamp::from_metadata(metadata)?),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error.into()),
        };
        ensure!(
            !source || previous.as_ref() == Some(&self.stamp),
            "The original file changed outside Corpus. Use Save As to preserve both versions."
        );

        let parent = target
            .parent()
            .context("The destination has no parent directory")?;
        let mut temp = NamedTempFile::new_in(parent)
            .context("Could not create a temporary file in the destination folder")?;
        if previous.is_some() {
            temp.as_file()
                .set_permissions(fs::metadata(target)?.permissions())?;
        }
        if dialect.bom {
            temp.write_all(BOM)?;
        }
        let mut writer = dialect.writer(temp.as_file_mut());
        if dialect.headers {
            let names = self.columns.iter().map(|column| column.name.as_str());
            if !save
                && !accept_formulas
                && let Some(column) = formula_column(names.clone())
            {
                return Ok(WriteOutcome::Formula { row: 0, column });
            }
            writer.write_record(names)?;
        }

        let sql = if matched {
            format!("{MATCHED_ROWS} ORDER BY matches.pos")
        } else {
            format!("{RAW_ROWS} ORDER BY id")
        };
        let mut statement = self.conn.prepare(&sql)?;
        let mut rows = statement.query([])?;
        job.report(operation, Some(0), Some(total as u64));
        let mut written = 0;
        while let Some(row) = rows.next()? {
            let cells: Vec<Cell<'_>> = serde_json::from_str(row.get_ref(1)?.as_str()?)?;
            let visible = self
                .columns
                .iter()
                .map(|column| cells::get(&cells, column.id));
            if !save
                && !accept_formulas
                && let Some(column) = formula_column(visible.clone())
            {
                return Ok(WriteOutcome::Formula {
                    row: row.get(0)?,
                    column,
                });
            }
            writer.write_record(visible)?;
            written += 1;
            if written % 4096 == 0 {
                job.check()?;
                job.report(operation, Some(written as u64), Some(total as u64));
            }
        }
        writer.flush()?;
        drop(writer);
        drop(rows);
        drop(statement);
        temp.as_file().sync_all()?;
        let stamp = Stamp::from_metadata(temp.as_file().metadata()?)?;
        job.check()?;
        if let Some(previous) = previous {
            if Stamp::read(target)? != previous {
                bail!("The destination changed while Corpus was writing. Try another filename.");
            }
            temp.persist(target)
                .context("Could not replace the destination file")?;
        } else {
            temp.persist_noclobber(target)
                .context("Could not create the destination file")?;
        }
        if save {
            self.path = target.to_path_buf();
            self.stamp = stamp;
            self.dialect = dialect;
            self.saved_revision = self.revision;
        }
        Ok(WriteOutcome::Written {
            document: Box::new(self.document()),
            rows: written,
        })
    }
}

fn formula_column<'a>(mut values: impl Iterator<Item = &'a str>) -> Option<usize> {
    values.position(|cell| {
        let trimmed = cell.trim_start_matches([' ', '\u{feff}']);
        trimmed.starts_with(['=', '+', '-', '@', '\t', '\r', '\n', '＝', '＋', '－', '＠'])
            && trimmed.parse::<f64>().is_err()
    })
}

fn preview(value: &str) -> String {
    match value.char_indices().nth(180) {
        Some((end, _)) => format!("{}…", &value[..end]),
        None => value.to_owned(),
    }
}

fn read_cells(conn: &Connection, id: i64) -> Result<Vec<String>> {
    let text: String = conn.query_row(
        "SELECT cells FROM records WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )?;
    Ok(serde_json::from_str(&text)?)
}

fn update_cells(conn: &Connection, id: i64, cells: &[String]) -> Result<()> {
    conn.execute(
        "UPDATE records SET cells = ?1 WHERE id = ?2",
        params![serde_json::to_string(cells)?, id],
    )?;
    Ok(())
}

fn set_cell(values: &mut Vec<String>, column: usize, value: String) {
    if column >= values.len() {
        values.resize_with(column + 1, String::new);
    }
    values[column] = value;
}

fn record_change(
    transaction: &rusqlite::Transaction<'_>,
    cursor: i64,
    from: i64,
    to: i64,
    change: &Change,
) -> Result<()> {
    transaction.execute("DELETE FROM history WHERE seq > ?1", params![cursor])?;
    transaction.execute(
        "INSERT INTO history (seq, change, from_revision, to_revision) VALUES (?1, ?2, ?3, ?4)",
        params![cursor + 1, serde_json::to_string(change)?, from, to],
    )?;
    Ok(())
}
