use std::borrow::Cow;

use serde::Deserialize;

// Common fields can borrow directly from SQLite's JSON buffer. Only escaped fields allocate.
#[derive(Deserialize)]
#[serde(transparent)]
pub struct Cell<'a>(#[serde(borrow)] pub Cow<'a, str>);

pub fn get<'row>(row: &'row [Cell<'_>], column: usize) -> &'row str {
    row.get(column).map_or("", |cell| cell.0.as_ref())
}
