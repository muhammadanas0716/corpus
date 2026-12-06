use std::{
    fs::{self, File},
    hint::black_box,
    io::{BufWriter, Write},
    path::Path,
    time::{Duration, Instant},
};

use anyhow::Result;
use serde_json::json;
use tempfile::tempdir;

use crate::{
    dataset::{ColumnChange, Dataset, ImportOptions, WriteOptions, WriteOutcome},
    delimited::{BOM, Delimiter},
    jobs::Job,
    query::Query,
};

const TRANSLATION: &str = include_str!("../fixtures/translation-review.csv");

fn open(path: &Path, job: &Job) -> Result<Dataset> {
    Dataset::import(
        1,
        path.to_path_buf(),
        ImportOptions {
            delimiter: None,
            headers: true,
        },
        path.parent().unwrap(),
        job,
    )
}

#[test]
fn roundtrips_utf8_bom_crlf_and_quoted_text() -> Result<()> {
    let folder = tempdir()?;
    let path = folder.path().join("translation.csv");
    let mut source = BOM.to_vec();
    source.extend(TRANSLATION.replace('\n', "\r\n").as_bytes());
    fs::write(&path, &source)?;
    let job = Job::new(None);
    let mut document = open(&path, &job)?;
    assert_eq!(fs::read(&path)?, source);
    assert!(document.document().bom);
    assert_eq!(document.document().rows, 18);
    assert_eq!(document.cell(4, 0)?, "00004");
    assert_eq!(
        document.cell(4, 2)?,
        "براہِ کرم ترجمہ دوبارہ دیکھیں۔\r\nکیا یہ جملہ درست ہے؟"
    );
    assert_eq!(
        document.cell(13, 1)?,
        "The term \"Corpus\" has a specific meaning."
    );
    assert_eq!(document.cell(17, 4)?, "");

    let updated = "  کیا یہ Corpus ہے؟\nEnglish, اُردو\rWith a quote: \"Hello\"  ";
    document.edit(4, 2, updated.to_owned())?;
    let saved = document.write(
        WriteOptions {
            target: &path,
            view: None,
            accept_formulas: false,
            save: true,
        },
        &job,
    )?;
    assert!(matches!(saved, WriteOutcome::Written { rows: 18, .. }));
    let output = fs::read(&path)?;
    assert!(output.starts_with(b"\xef\xbb\xbfid,source_text,translation,status,reviewer\r\n"));
    let reloaded = open(&path, &job)?;
    for index in 0..18 {
        let current = document.record_at(0, index)?;
        let reopened = reloaded.record_at(0, index)?;
        assert_eq!(current.cells, reopened.cells);
    }
    assert_eq!(reloaded.cell(4, 2)?, updated);
    assert_eq!(document.cell(4, 0)?, "00004");
    assert!(!document.state().dirty);
    assert!(document.undo_redo(false)?.document.state.dirty);
    assert!(!document.undo_redo(true)?.document.state.dirty);
    document.undo_redo(false)?;
    assert!(document.edit(4, 2, "alternate".into())?.dirty);
    assert!(!document.state().can_redo);
    Ok(())
}

#[test]
fn detects_tabs_and_supports_headerless_override() -> Result<()> {
    let folder = tempdir()?;
    let job = Job::new(None);
    let path = folder.path().join("urdu.tsv");
    fs::write(&path, "id\ttranslation\n001\t\"اُردو\tمتن\"\n002\t\n")?;
    let document = open(&path, &job)?;
    assert_eq!(document.document().delimiter, Delimiter::Tab);
    assert_eq!(document.cell(1, 1)?, "اُردو\tمتن");
    assert_eq!(document.cell(2, 1)?, "");
    let source = folder.path().join("headerless.csv");
    fs::write(&source, "001;  text ;\n002;\"Comma, in field\";اُردو\n")?;
    let mut document = Dataset::import(
        2,
        source.clone(),
        ImportOptions {
            delimiter: Some(Delimiter::Semicolon),
            headers: false,
        },
        folder.path(),
        &job,
    )?;
    assert_eq!(
        document.document().columns,
        ["Column 1", "Column 2", "Column 3"]
    );
    assert_eq!(document.cell(1, 1)?, "  text ");
    assert_eq!(document.cell(1, 2)?, "");
    let dest = folder.path().join("headerless.tsv");
    document.write(
        WriteOptions {
            target: &dest,
            view: None,
            accept_formulas: false,
            save: true,
        },
        &job,
    )?;
    assert!(fs::read_to_string(&dest)?.starts_with("001\t  text \t\n"));
    assert_eq!(document.document().delimiter, Delimiter::Tab);
    Ok(())
}

#[test]
fn sorted_filtered_view_and_export_keep_source_order() -> Result<()> {
    let folder = tempdir()?;
    let path = folder.path().join("translation.csv");
    fs::write(&path, TRANSLATION)?;
    let job = Job::new(None);
    let mut document = open(&path, &job)?;
    let query = serde_json::from_value(json!({
        "search": "اُردو", "caseSensitive": false,
        "filter": {"column": 3, "operator": "equals", "value": "APPROVED"},
        "sort": {"column": 0, "descending": true},
    }))?;
    let view = document.query(query, &job)?;
    assert_eq!(view.count, 1);
    assert_eq!(
        document.page(view.token, 0, 28, &[2, 0])?[0].cells,
        ["ماڈل کو اُردو کے ڈیٹا پر تربیت دی گئی۔", "00006"]
    );
    let sorted = document.query(
        serde_json::from_value(json!({
            "search": "", "caseSensitive": false, "sort": {"column": 0, "descending": true},
        }))?,
        &job,
    )?;
    assert_eq!(document.record_at(sorted.token, 0)?.id, 18);
    assert_eq!(document.record_at(sorted.token, 9)?.id, 9);
    let exported = folder.path().join("view.tsv");
    document.write(
        WriteOptions {
            target: &exported,
            view: Some(sorted.token),
            accept_formulas: false,
            save: false,
        },
        &job,
    )?;
    assert_eq!(open(&exported, &job)?.cell(1, 0)?, "00018");
    assert_eq!(fs::read_to_string(&path)?, TRANSLATION);
    assert!(!document.state().dirty);
    Ok(())
}

#[test]
fn rejects_malformed_input_and_checks_writes_before_replacing_files() -> Result<()> {
    let folder = tempdir()?;
    let path = folder.path().join("test.csv");
    let job = Job::new(None);
    for malformed in [
        b"a,b\n1,\"unclosed".as_slice(),
        b"a,b\n1,2,3\n",
        b"a,b\n1,\xff\n",
    ] {
        fs::write(&path, malformed)?;
        assert!(
            open(&path, &job).is_err(),
            "accepted malformed input: {malformed:?}"
        );
    }

    fs::write(&path, "id,text\n1,=formula()\n")?;
    let mut document = open(&path, &job)?;
    let export = folder.path().join("export.csv");
    fs::write(&export, "preexisting")?;
    assert!(matches!(
        document.write(
            WriteOptions {
                target: &export,
                view: None,
                accept_formulas: false,
                save: false,
            },
            &job
        )?,
        WriteOutcome::Formula { row: 1, column: 1 }
    ));
    assert_eq!(fs::read_to_string(&export)?, "preexisting");
    let cancelled = Job::new(None);
    cancelled.cancel();
    assert!(document.query(Query::default(), &cancelled).is_err());
    assert!(
        document
            .write(
                WriteOptions {
                    target: &export,
                    view: None,
                    accept_formulas: true,
                    save: false,
                },
                &cancelled
            )
            .is_err()
    );
    assert_eq!(fs::read_to_string(&export)?, "preexisting");
    fs::write(&path, "external changes\n")?;
    assert!(
        document
            .write(
                WriteOptions {
                    target: &path,
                    view: None,
                    accept_formulas: true,
                    save: true,
                },
                &job
            )
            .is_err()
    );
    assert_eq!(fs::read_to_string(&path)?, "external changes\n");
    Ok(())
}

#[test]
fn column_changes_preserve_ids_values_and_undo_through_save() -> Result<()> {
    let folder = tempdir()?;
    let path = folder.path().join("columns.csv");
    fs::write(
        &path,
        "id,translation,reviewer\n001,اُردو,alice\n002,متن,bob\n",
    )?;
    let job = Job::new(None);
    let mut document = open(&path, &job)?;
    let add = document.change_columns(ColumnChange::Add {
        name: "Notes".into(),
    })?;
    assert_eq!(
        add.document.columns,
        ["id", "translation", "reviewer", "Notes"]
    );
    assert_eq!(document.cell(2, 3)?, "");
    document.edit(2, 3, "new note".into())?;
    assert_eq!(document.preview_column(1)?, ["اُردو", "متن"]);
    let remove = document.change_columns(serde_json::from_value(json!({
        "kind": "delete", "columnId": 1,
    }))?)?;
    assert!(remove.document.state.dirty);
    assert_eq!(remove.document.column_ids, [0, 2, 3]);
    let view = document.query(
        serde_json::from_value(json!({
            "search": "اُردو", "caseSensitive": false,
        }))?,
        &job,
    )?;
    assert_eq!(view.count, 0, "Global search must ignore deleted columns");
    let sorted = document.query(
        serde_json::from_value(json!({
            "search": "", "caseSensitive": false, "sort": {"column": 2, "descending": false},
            "filter": {"column": 2, "operator": "empty", "value": ""},
        }))?,
        &job,
    )?;
    assert_eq!(
        sorted.count, 1,
        "A column that has never been edited is logically empty"
    );
    assert_eq!(
        document.page(sorted.token, 0, 1, &[0, 1, 2])?[0].cells,
        ["001", "alice", ""]
    );
    assert_eq!(document.undo_redo(false)?.document.column_ids, [0, 1, 2, 3]);
    assert_eq!(document.cell(1, 1)?, "اُردو");
    assert_eq!(document.cell(2, 3)?, "new note");
    document.undo_redo(true)?;
    document.write(
        WriteOptions {
            target: &path,
            view: None,
            accept_formulas: false,
            save: true,
        },
        &job,
    )?;
    let reloaded = open(&path, &job)?;
    assert_eq!(reloaded.document().columns, ["id", "reviewer", "Notes"]);
    assert_eq!(reloaded.record_at(0, 0)?.cells, ["001", "alice", ""]);
    assert_eq!(reloaded.record_at(0, 1)?.cells, ["002", "bob", "new note"]);
    assert!(document.undo_redo(false)?.document.state.dirty);
    Ok(())
}

#[test]
#[ignore = "explicit performance benchmark"]
fn benchmark_million_rows() -> Result<()> {
    let folder = tempdir()?;
    let job = Job::new(None);
    for limit in [1_000, 100_000, 1_000_000] {
        let path = folder.path().join("benchmark.csv");
        let mut input = BufWriter::new(File::create(&path)?);
        writeln!(input, "id,source_text,translation,status,reviewer")?;
        for index in 0..limit {
            let status = if index % 50 == 0 {
                "needs_review"
            } else {
                "approved"
            };
            writeln!(
                input,
                "{index:07},Please verify the original prompt.,براہِ کرم اصل متن کی تصدیق کریں۔,{status},reviewer"
            )?;
        }
        input.flush()?;
        drop(input);

        let start = Instant::now();
        let mut document = open(&path, &job)?;
        let import = start.elapsed();

        let mut windows = Vec::new();
        for index in 0..200 {
            let offset = (index * 41_393) % (limit - 48);
            let start = Instant::now();
            let window = document.page(0, offset, 48, &[0, 1, 2, 3, 4])?;
            black_box(serde_json::to_vec(&window)?);
            windows.push(start.elapsed());
        }
        windows.sort_unstable();
        let p95 = windows[189];

        let start = Instant::now();
        let search = document.query(
            serde_json::from_value(json!({
                "search": "NEEDS_REVIEW", "caseSensitive": false,
            }))?,
            &job,
        )?;
        let search_time = start.elapsed();
        assert_eq!(search.count, limit / 50);

        let start = Instant::now();
        let sort = document.query(
            serde_json::from_value(json!({
                "search": "", "caseSensitive": false, "sort": {"column": 0, "descending": true},
            }))?,
            &job,
        )?;
        let sort_time = start.elapsed();
        assert_eq!(document.record_at(sort.token, 0)?.id, limit);

        let start = Instant::now();
        document.edit(limit, 3, "updated".into())?;
        let edit = start.elapsed();

        let start = Instant::now();
        let output = folder.path().join("benchmark-save.csv");
        document.write(
            WriteOptions {
                target: &output,
                view: None,
                accept_formulas: false,
                save: true,
            },
            &job,
        )?;
        let save = start.elapsed();
        let start = Instant::now();
        let added = document.change_columns(ColumnChange::Add {
            name: "Notes".to_owned(),
        })?;
        let add_column = start.elapsed();
        let column_id = *added.document.column_ids.last().unwrap();
        let start = Instant::now();
        document.change_columns(ColumnChange::Delete { column_id })?;
        let delete_column = start.elapsed();
        let ms = |d: Duration| d.as_secs_f64() * 1000.0;
        println!(
            "{limit} rows / {} bytes | open {:.2} ms | window p95 {:.2} ms | search {:.2} ms | sort {:.2} ms | edit {:.2} ms | save {:.2} ms | add column {:.2} ms | delete column {:.2} ms",
            fs::metadata(path)?.len(),
            ms(import),
            ms(p95),
            ms(search_time),
            ms(sort_time),
            ms(edit),
            ms(save),
            ms(add_column),
            ms(delete_column),
        );
    }
    Ok(())
}

#[test]
#[ignore = "explicit performance benchmark"]
fn benchmark_wide_dataset() -> Result<()> {
    let folder = tempdir()?;
    let job = Job::new(None);
    let path = folder.path().join("wide.tsv");
    let mut input = BufWriter::new(File::create(&path)?);
    writeln!(
        input,
        "{}",
        (1..=320)
            .map(|i| format!("field_{i}"))
            .collect::<Vec<_>>()
            .join("\t")
    )?;
    let pattern = [
        "00101",
        "نیا متن",
        "source value",
        "",
        "English + اُردو",
        "approved",
        "  spaces ",
        "translation",
    ]
    .repeat(40)
    .join("\t");
    for _ in 0..20_000 {
        writeln!(input, "{pattern}")?;
    }
    input.flush()?;
    drop(input);
    let start = Instant::now();
    let document = open(&path, &job)?;
    let import = start.elapsed();
    let columns = (305..317).collect::<Vec<_>>();
    let mut windows = Vec::new();
    for index in 0..200 {
        let start = Instant::now();
        let window = document.page(0, (index * 873) % 19_950, 48, &columns)?;
        black_box(serde_json::to_vec(&window)?);
        windows.push(start.elapsed());
    }
    windows.sort_unstable();
    println!(
        "20000 rows × 320 columns / {} bytes | open {:.2} ms | window p95 {:.2} ms",
        fs::metadata(path)?.len(),
        import.as_secs_f64() * 1000.0,
        windows[189].as_secs_f64() * 1000.0
    );
    Ok(())
}
