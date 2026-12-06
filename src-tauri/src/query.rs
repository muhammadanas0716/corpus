use anyhow::{Result, ensure};
use regex::{Regex, RegexBuilder};
use rusqlite::{Connection, functions::FunctionFlags, params};
use serde::Deserialize;

use crate::{
    cells::{self, Cell},
    jobs::Job,
};

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    pub search: String,
    pub case_sensitive: bool,
    pub filter: Option<Filter>,
    pub sort: Option<Sort>,
}

#[derive(Clone, Deserialize)]
pub struct Filter {
    column: usize,
    operator: Operator,
    value: String,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Operator {
    Contains,
    Equals,
    Empty,
    NotEmpty,
}

#[derive(Clone, Deserialize)]
pub struct Sort {
    column: usize,
    descending: bool,
}

impl Query {
    pub fn is_default(&self) -> bool {
        self.search.is_empty() && self.filter.is_none() && self.sort.is_none()
    }

    pub fn materialize(
        self,
        connection: &mut Connection,
        columns: Vec<usize>,
        job: &Job,
    ) -> Result<i64> {
        ensure!(
            self.filter
                .as_ref()
                .is_none_or(|filter| filter.column < columns.len()),
            "Invalid filter column"
        );
        ensure!(
            self.sort
                .as_ref()
                .is_none_or(|sort| sort.column < columns.len()),
            "Invalid sort column"
        );

        let order = if self.sort.as_ref().is_some_and(|sort| sort.descending) {
            "DESC"
        } else {
            "ASC"
        };
        let selector = self
            .sort
            .as_ref()
            .map(|sort| format!("$[{}]", columns[sort.column]));
        let where_clause = if self.search.is_empty() && self.filter.is_none() {
            ""
        } else {
            "WHERE corpus_matches(cells)"
        };
        let order_clause = if selector.is_some() {
            format!("ORDER BY coalesce(json_extract(cells, ?1), '') COLLATE BINARY {order}, id")
        } else {
            "ORDER BY id".to_owned()
        };

        let search = if self.search.is_empty() {
            None
        } else {
            Some(MatchText::new(self.search, false, self.case_sensitive)?)
        };
        let filter = self
            .filter
            .map(|filter| {
                let matcher = match filter.operator {
                    Operator::Contains => {
                        Some(MatchText::new(filter.value, false, self.case_sensitive)?)
                    }
                    Operator::Equals => {
                        Some(MatchText::new(filter.value, true, self.case_sensitive)?)
                    }
                    Operator::Empty | Operator::NotEmpty => None,
                };
                Ok::<_, anyhow::Error>((columns[filter.column], filter.operator, matcher))
            })
            .transpose()?;
        connection.create_scalar_function(
            "corpus_matches",
            1,
            FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
            move |ctx| {
                let source = ctx.get_raw(0).as_str()?;
                let row: Vec<Cell<'_>> = serde_json::from_str(source)
                    .map_err(|error| rusqlite::Error::UserFunctionError(Box::new(error)))?;
                if let Some((column, operator, matcher)) = &filter {
                    let cell = cells::get(&row, *column);
                    let matches = match operator {
                        Operator::Empty => cell.is_empty(),
                        Operator::NotEmpty => !cell.is_empty(),
                        Operator::Contains | Operator::Equals => matcher
                            .as_ref()
                            .is_some_and(|matcher| matcher.matches(cell)),
                    };
                    if !matches {
                        return Ok(false);
                    }
                }
                Ok(search.as_ref().is_none_or(|matcher| {
                    columns
                        .iter()
                        .any(|&column| matcher.matches(cells::get(&row, column)))
                }))
            },
        )?;

        let cancellation = job.clone();
        connection.progress_handler(2_000, Some(move || cancellation.cancelled()))?;
        let result = (|| {
            let transaction = connection.transaction()?;
            transaction.execute("DELETE FROM matches", [])?;
            let statement = format!(
                "INSERT INTO matches (id) SELECT id FROM records {where_clause} {order_clause}"
            );
            let count = match selector {
                Some(path) => transaction.execute(&statement, params![path])?,
                None => transaction.execute(&statement, [])?,
            };
            job.check()?;
            transaction.commit()?;
            Ok(count as i64)
        })();
        connection.progress_handler(0, None::<fn() -> bool>)?;
        // The search function captures the last query, so remove it after each rebuild.
        connection.remove_function("corpus_matches", 1)?;
        if result.is_err() {
            job.check()?;
        }
        result
    }
}

enum MatchText {
    Contains(String),
    Exact(String),
    IgnoreCase(Regex),
}

impl MatchText {
    fn new(input: String, exact: bool, case_sensitive: bool) -> Result<Self> {
        if case_sensitive {
            return Ok(if exact {
                Self::Exact(input)
            } else {
                Self::Contains(input)
            });
        }
        let escaped = regex::escape(&input);
        let pattern = if exact {
            format!(r"\A{escaped}\z")
        } else {
            escaped
        };
        Ok(Self::IgnoreCase(
            RegexBuilder::new(&pattern).case_insensitive(true).build()?,
        ))
    }

    fn matches(&self, value: &str) -> bool {
        match self {
            Self::Contains(input) => value.contains(input),
            Self::Exact(input) => value == input,
            Self::IgnoreCase(pattern) => pattern.is_match(value),
        }
    }
}
