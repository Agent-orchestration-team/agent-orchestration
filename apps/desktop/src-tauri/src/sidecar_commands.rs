//! Tauri commands and `step.status` event forwarding for the persistent Sidecar (KAN-20).
//!
//! Existing `agent_task`, `workspace_query`, and `receive_user_input` commands are untouched.

use crate::sidecar::{STEP_STATUS_EVENT, SidecarError, SidecarManager, StepStatusEvent};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, sync::Arc};
use tauri::{Emitter, Manager};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StartRunRequest {
    #[serde(default)]
    pub request_id: Option<String>,
    pub task_id: String,
    #[serde(default)]
    pub inputs: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StartRunResponse {
    pub request_id: String,
    pub run: Value,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CancelRunRequest {
    #[serde(default)]
    pub target_request_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CancelRunResponse {
    pub target_request_id: String,
    pub accepted: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SidecarCommandError {
    pub code: String,
    pub message: String,
}

impl From<SidecarError> for SidecarCommandError {
    fn from(err: SidecarError) -> Self {
        Self {
            code: err.code().to_owned(),
            message: err.to_string(),
        }
    }
}

/// Connects the Sidecar's `step.status` event hook to Tauri's global event bus so the
/// frontend (KAN-25) receives ordered step updates on `sidecar://step-status`.
pub fn install_step_event_emitter<R: tauri::Runtime>(
    manager: &SidecarManager,
    app: tauri::AppHandle<R>,
) {
    manager.set_event_sink(Some(Arc::new(move |event: StepStatusEvent| {
        let _ = app.emit(STEP_STATUS_EVENT, event);
    })));
}

fn validate_task_run_data(data: &Value, expected_task_id: &str) -> Result<(), SidecarError> {
    let obj = data.as_object().ok_or_else(|| {
        SidecarError::InvalidProtocol("task.run 응답 data가 객체가 아닙니다.".into())
    })?;
    if obj.contains_key("requestId") {
        return Err(SidecarError::InvalidProtocol(
            "task.run 응답 data에 requestId가 포함될 수 없습니다.".into(),
        ));
    }
    if obj.get("taskId").and_then(Value::as_str) != Some(expected_task_id) {
        return Err(SidecarError::InvalidProtocol(
            "task.run 응답의 taskId가 요청과 일치하지 않습니다.".into(),
        ));
    }
    for key in ["runId", "mode", "status", "markdown", "recordPath"] {
        if !obj.get(key).is_some_and(Value::is_string) {
            return Err(SidecarError::InvalidProtocol(format!(
                "task.run 응답에 문자열 {key} 필드가 없습니다."
            )));
        }
    }
    if !matches!(
        obj.get("mode").and_then(Value::as_str),
        Some("demo" | "live")
    ) {
        return Err(SidecarError::InvalidProtocol(
            "task.run 응답의 mode 값이 올바르지 않습니다.".into(),
        ));
    }
    if !obj.get("issues").is_some_and(Value::is_array) {
        return Err(SidecarError::InvalidProtocol(
            "task.run 응답에 issues 배열이 없습니다.".into(),
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn sidecar_run_start<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request: StartRunRequest,
) -> Result<StartRunResponse, SidecarCommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let manager = app.state::<SidecarManager>();
        let inputs = serde_json::to_value(&request.inputs).map_err(|e| {
            SidecarError::InvalidRequest(format!("inputs 직렬화 실패: {e}"))
        })?;
        let (request_id, run) =
            manager.start_run(request.request_id, &request.task_id, inputs)?;
        validate_task_run_data(&run, &request.task_id)?;
        Ok(StartRunResponse { request_id, run })
    })
    .await
    .map_err(|_| SidecarCommandError {
        code: "TASK_JOIN_ERROR".into(),
        message: "Sidecar 실행 작업 처리에 실패했습니다.".into(),
    })?
}

#[tauri::command]
pub async fn sidecar_run_cancel<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    request: CancelRunRequest,
) -> Result<CancelRunResponse, SidecarCommandError> {
    tauri::async_runtime::spawn_blocking(move || {
        let manager = app.state::<SidecarManager>();
        let data = manager.cancel_run(request.target_request_id)?;
        let target_request_id = data
            .get("targetRequestId")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or_else(|| {
                SidecarError::InvalidProtocol("run.cancel 응답에 targetRequestId가 없습니다.".into())
            })?;
        let accepted = data
            .get("accepted")
            .and_then(Value::as_bool)
            .ok_or_else(|| {
                SidecarError::InvalidProtocol("run.cancel 응답에 accepted가 없습니다.".into())
            })?;
        Ok(CancelRunResponse {
            target_request_id,
            accepted,
        })
    })
    .await
    .map_err(|_| SidecarCommandError {
        code: "TASK_JOIN_ERROR".into(),
        message: "Sidecar 취소 작업 처리에 실패했습니다.".into(),
    })?
}
