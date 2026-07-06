use anyhow::{Context, Result, anyhow};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JournalRecord {
    pub version: u8,
    pub sequence: u64,
    pub command_type: String,
    pub payload: Value,
    pub outcome: String,
    pub previous_hash: String,
    pub record_hash: String,
}

pub struct Journal {
    path: PathBuf,
    file: File,
    sequence: u64,
    previous_hash: String,
}

impl Journal {
    pub fn open(path: impl AsRef<Path>) -> Result<(Self, Vec<JournalRecord>)> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("create {}", parent.display()))?;
        }
        let records = read_and_verify(&path)?;
        let sequence = records.last().map_or(0, |r| r.sequence);
        let previous_hash = records
            .last()
            .map_or_else(|| "0".repeat(64), |r| r.record_hash.clone());
        let file = OpenOptions::new().create(true).append(true).open(&path)?;
        Ok((
            Self {
                path,
                file,
                sequence,
                previous_hash,
            },
            records,
        ))
    }

    pub fn append(
        &mut self,
        command_type: &str,
        payload: Value,
        outcome: &str,
    ) -> Result<JournalRecord> {
        let sequence = self.sequence + 1;
        let record_hash = hash_record(
            sequence,
            command_type,
            &payload,
            outcome,
            &self.previous_hash,
        );
        let record = JournalRecord {
            version: 1,
            sequence,
            command_type: command_type.to_owned(),
            payload,
            outcome: outcome.to_owned(),
            previous_hash: self.previous_hash.clone(),
            record_hash: record_hash.clone(),
        };
        serde_json::to_writer(&mut self.file, &record)?;
        self.file.write_all(b"\n")?;
        self.file.flush()?;
        self.file.sync_data()?;
        self.sequence = sequence;
        self.previous_hash = record_hash;
        Ok(record)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

pub fn read_and_verify(path: &Path) -> Result<Vec<JournalRecord>> {
    if !path.exists() {
        return Ok(Vec::new());
    }
    let mut expected_sequence = 1;
    let mut previous_hash = "0".repeat(64);
    let mut records = Vec::new();
    for line in BufReader::new(File::open(path)?).lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let record: JournalRecord = serde_json::from_str(&line)?;
        if record.sequence != expected_sequence || record.previous_hash != previous_hash {
            return Err(anyhow!("journal sequence/hash chain mismatch"));
        }
        let expected_hash = hash_record(
            record.sequence,
            &record.command_type,
            &record.payload,
            &record.outcome,
            &record.previous_hash,
        );
        if record.record_hash != expected_hash {
            return Err(anyhow!("journal record hash mismatch"));
        }
        expected_sequence += 1;
        previous_hash = record.record_hash.clone();
        records.push(record);
    }
    Ok(records)
}

fn hash_record(
    sequence: u64,
    command_type: &str,
    payload: &Value,
    outcome: &str,
    previous: &str,
) -> String {
    let canonical = serde_json::to_vec(&(sequence, command_type, payload, outcome, previous))
        .expect("serializable");
    hex::encode(Sha256::digest(canonical))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn journal_round_trip_verifies_hash_chain() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("journal.jsonl");
        let (mut journal, records) = Journal::open(&path).unwrap();
        assert!(records.is_empty());
        journal
            .append("place", serde_json::json!({"id":"1"}), "accepted")
            .unwrap();
        journal
            .append("cancel", serde_json::json!({"id":"1"}), "accepted")
            .unwrap();
        drop(journal);
        let (_, replay) = Journal::open(&path).unwrap();
        assert_eq!(replay.len(), 2);
        assert_eq!(replay[1].previous_hash, replay[0].record_hash);
    }
}
