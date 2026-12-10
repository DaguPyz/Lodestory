use crate::command_error::TauriCommandError;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, BufReader, Write},
    path::PathBuf,
};
use tauri::{AppHandle, State};

const SCHEMA_VERSION: u32 = 1;

fn settings_write_error(error: io::Error) -> TauriCommandError {
    TauriCommandError::new(
        "SETTINGS_WRITE_FAILED",
        format!("无法保存 settings.json：{error}"),
    )
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsDocument {
    schema_version: u32,
    revision: u64,
    overrides: Map<String, Value>,
}

impl Default for SettingsDocument {
    fn default() -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            revision: 0,
            overrides: Map::new(),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsSnapshot {
    exists: bool,
    document: SettingsDocument,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsCommit {
    committed: bool,
    #[serde(flatten)]
    snapshot: SettingsSnapshot,
}

pub struct AppSettings {
    directory: PathBuf,
}

impl AppSettings {
    pub fn new(directory: PathBuf) -> Self {
        Self { directory }
    }

    fn read(&self) -> Result<SettingsSnapshot, TauriCommandError> {
        let file = match File::open(self.directory.join("settings.json")) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(SettingsSnapshot {
                    exists: false,
                    document: SettingsDocument::default(),
                });
            }
            Err(error) => {
                return Err(TauriCommandError::new(
                    "SETTINGS_READ_FAILED",
                    format!("无法读取 settings.json：{error}"),
                ))
            }
        };
        let document: SettingsDocument =
            serde_json::from_reader(BufReader::new(file)).map_err(|_| {
                TauriCommandError::new("SETTINGS_INVALID_FORMAT", "settings.json 格式无效。")
            })?;
        if document.schema_version != SCHEMA_VERSION {
            return Err(TauriCommandError::new(
                "SETTINGS_UNSUPPORTED_VERSION",
                "settings.json 的版本不受支持。",
            ));
        }
        Ok(SettingsSnapshot {
            exists: true,
            document,
        })
    }

    fn lock(&self) -> Result<File, TauriCommandError> {
        fs::create_dir_all(&self.directory).map_err(settings_write_error)?;
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.directory.join(".settings.lock"))
            .map_err(settings_write_error)?;
        lock.lock().map_err(settings_write_error)?;
        Ok(lock)
    }

    fn stage_document(
        &self,
        document: &SettingsDocument,
    ) -> Result<tempfile::NamedTempFile, TauriCommandError> {
        let mut temporary = tempfile::Builder::new()
            .prefix(".settings-")
            .tempfile_in(&self.directory)
            .map_err(settings_write_error)?;
        serde_json::to_writer_pretty(&mut temporary, document).map_err(|error| {
            TauriCommandError::new(
                "SETTINGS_WRITE_FAILED",
                format!("无法编码 settings.json：{error}"),
            )
        })?;
        temporary.write_all(b"\n").map_err(settings_write_error)?;
        temporary
            .as_file()
            .sync_all()
            .map_err(settings_write_error)?;
        Ok(temporary)
    }

    fn commit(&self, mut next: SettingsDocument) -> Result<SettingsCommit, TauriCommandError> {
        if next.schema_version != SCHEMA_VERSION {
            return Err(TauriCommandError::new(
                "SETTINGS_UNSUPPORTED_VERSION",
                "settings.json 的版本不受支持。",
            ));
        }
        let _lock = self.lock()?;
        let current = self.read()?;
        if current.document.revision != next.revision {
            return Ok(SettingsCommit {
                committed: false,
                snapshot: current,
            });
        }
        if current.document == next {
            return Ok(SettingsCommit {
                committed: true,
                snapshot: current,
            });
        }
        next.revision = current.document.revision.checked_add(1).ok_or_else(|| {
            TauriCommandError::new("SETTINGS_REVISION_OVERFLOW", "设置版本号超出范围。")
        })?;
        self.stage_document(&next)?
            .persist(self.directory.join("settings.json"))
            .map_err(|error| settings_write_error(error.error))?;
        Ok(SettingsCommit {
            committed: true,
            snapshot: self.read()?,
        })
    }
}

#[tauri::command]
pub fn read_app_settings(
    settings: State<'_, AppSettings>,
) -> Result<SettingsSnapshot, TauriCommandError> {
    settings.read()
}

#[tauri::command]
pub async fn commit_app_settings(
    app: AppHandle,
    document: SettingsDocument,
) -> Result<SettingsCommit, TauriCommandError> {
    use tauri::Manager;

    tauri::async_runtime::spawn_blocking(move || app.state::<AppSettings>().commit(document))
        .await
        .map_err(|_| TauriCommandError::new("SETTINGS_WRITE_FAILED", "保存设置的任务已中断。"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn settings_commits_reject_stale_snapshots() {
        let directory = tempfile::tempdir().unwrap();
        let settings = AppSettings::new(directory.path().to_owned());
        let initial = settings.read().unwrap();
        assert!(!initial.exists);
        let mut first = initial.document;
        let mut stale = first.clone();
        first.overrides.insert("ui.motion".into(), json!("reduce"));
        let saved = settings.commit(first).unwrap();
        assert!(saved.committed);
        assert!(saved.snapshot.exists);
        assert_eq!(saved.snapshot.document.revision, 1);
        stale.overrides.insert("i18n.locale".into(), json!("en"));
        let rejected = settings.commit(stale).unwrap();
        assert!(!rejected.committed);
        assert_eq!(rejected.snapshot.document, saved.snapshot.document);
        assert_eq!(settings.read().unwrap().document, saved.snapshot.document);
    }

    #[test]
    fn corrupt_settings_are_preserved_on_write_failure() {
        let directory = tempfile::tempdir().unwrap();
        let settings = AppSettings::new(directory.path().to_owned());
        let path = directory.path().join("settings.json");
        fs::write(&path, "{broken").unwrap();
        let error = settings.commit(SettingsDocument::default()).unwrap_err();
        assert_eq!(
            serde_json::to_value(error).unwrap(),
            json!({"code": "SETTINGS_INVALID_FORMAT", "message": "settings.json 格式无效。"})
        );
        assert_eq!(fs::read_to_string(path).unwrap(), "{broken");
    }
}
