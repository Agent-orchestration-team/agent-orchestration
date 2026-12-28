//! Persistent Node.js Runtime Sidecar client (Protocol v1).
//!
//! Manages a single child process speaking newline-delimited JSON (NDJSON; request max 1,000,000
//! bytes, response max 8,000,000 bytes) over stdin/stdout. Method allowlisting follows the
//! sidecar's `ready.methods`, `step.status` preserves known and unknown fields, sessions recycle
//! before the 1,000-request `SESSION_LIMIT`, stdin writes are bounded by request deadlines, and
//! shutdown cleanup never blocks on a wedged write.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    collections::HashMap,
    ffi::OsString,
    fmt,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        Arc, Condvar, Mutex, RwLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{self, RecvTimeoutError, Sender},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub const PROTOCOL_VERSION: u64 = 1;
pub const MAX_REQUEST_BYTES: usize = 1_000_000;
pub const MAX_RESPONSE_BYTES: usize = 8_000_000;
/// Sidecar (`service.ts`) rejects requests with `SESSION_LIMIT` once 1,000 unique IDs are seen.
/// Recycling at 999 keeps one reserve slot so an in-flight `run.cancel` can still finish safely.
pub const DEFAULT_MAX_REQUESTS_PER_SESSION: u64 = 999;
const HARD_SESSION_LIMIT: u64 = 1_000;
pub const STEP_STATUS_EVENT: &str = "sidecar://step-status";
pub const DEFAULT_READY_TIMEOUT: Duration = Duration::from_secs(15);
pub const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(345);
const SHUTDOWN_GRACE_TIMEOUT: Duration = Duration::from_millis(500);
const READY_POLL_INTERVAL: Duration = Duration::from_millis(50);
const DEFAULT_DB_RELATIVE_PATH: &str = "runtime/agent-runtime.sqlite";
const DEFAULT_TASKS_DIR_NAME: &str = "desktop-tasks";
const SIDECAR_SCRIPT: &str = "src/ipc/sidecar.ts";
pub const AUTO_REQUEST_ID_PREFIX: &str = "sc-auto-";
const MAX_INPUT_KEY_CHARS: usize = 100;
const MAX_INPUT_VALUE_CHARS: usize = 20_000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepStatusEvent {
    pub request_id: String,
    pub step_id: String,
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sequence: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reused: Option<bool>,
    #[serde(flatten, default, skip_serializing_if = "Map::is_empty")]
    pub extra: Map<String, Value>,
}

pub type EventSink = Arc<dyn Fn(StepStatusEvent) + Send + Sync>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SidecarError {
    InvalidRequest(String),
    Busy,
    NotRunning,
    FrameTooLarge,
    InvalidUtf8,
    InvalidJson,
    InvalidProtocol(String),
    DataDirUnavailable,
    SpawnFailed(String),
    Io(String),
    ProcessExited,
    Timeout,
    Shutdown,
    Remote { code: String, message: String },
}

impl SidecarError {
    pub fn code(&self) -> &str {
        match self {
            Self::InvalidRequest(_) => "INVALID_REQUEST",
            Self::Busy => "BUSY",
            Self::NotRunning => "NOT_RUNNING",
            Self::FrameTooLarge => "FRAME_TOO_LARGE",
            Self::InvalidUtf8 => "INVALID_UTF8",
            Self::InvalidJson => "INVALID_JSON",
            Self::InvalidProtocol(_) => "INVALID_PROTOCOL",
            Self::DataDirUnavailable => "DATA_DIR_UNAVAILABLE",
            Self::SpawnFailed(_) => "SPAWN_FAILED",
            Self::Io(_) => "IO_ERROR",
            Self::ProcessExited => "PROCESS_EXITED",
            Self::Timeout => "TIMEOUT",
            Self::Shutdown => "SHUTDOWN",
            Self::Remote { code, .. } => code.as_str(),
        }
    }
}

impl fmt::Display for SidecarError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidRequest(msg) => write!(f, "잘못된 Sidecar 요청: {msg}"),
            Self::Busy => write!(f, "이미 실행 중인 Sidecar 작업이 있습니다."),
            Self::NotRunning => write!(f, "해당 요청은 현재 실행 중이 아닙니다."),
            Self::FrameTooLarge => write!(
                f,
                "Sidecar 메시지 크기가 한도(요청 {MAX_REQUEST_BYTES}바이트 / 응답 {MAX_RESPONSE_BYTES}바이트)를 초과했습니다."
            ),
            Self::InvalidUtf8 => write!(f, "Sidecar 메시지가 올바른 UTF-8이 아닙니다."),
            Self::InvalidJson => write!(f, "Sidecar 메시지가 올바른 JSON이 아닙니다."),
            Self::InvalidProtocol(msg) => write!(f, "Sidecar 프로토콜 오류: {msg}"),
            Self::DataDirUnavailable => write!(f, "앱 데이터 폴더를 확인할 수 없습니다."),
            Self::SpawnFailed(msg) => write!(f, "Sidecar 실행 실패: {msg}"),
            Self::Io(msg) => write!(f, "Sidecar 입출력 오류: {msg}"),
            Self::ProcessExited => write!(f, "Sidecar 프로세스가 비정상 종료되었습니다."),
            Self::Timeout => write!(f, "Sidecar 응답 시간이 초과되었습니다."),
            Self::Shutdown => write!(f, "Sidecar가 종료되었습니다."),
            Self::Remote { code, message } => write!(f, "{code}: {message}"),
        }
    }
}

impl std::error::Error for SidecarError {}

#[derive(Debug, Clone)]
pub struct SidecarConfig {
    pub command: OsString,
    pub args: Vec<OsString>,
    pub cwd: Option<PathBuf>,
    pub runtime_db: Option<PathBuf>,
    pub desktop_tasks_dir: Option<PathBuf>,
    pub ready_timeout: Duration,
    pub request_timeout: Duration,
    pub max_requests_per_session: u64,
}

impl SidecarConfig {
    pub fn for_runtime(data_root: Result<PathBuf, &'static str>) -> Result<Self, SidecarError> {
        let data_root = data_root.map_err(|_| SidecarError::DataDirUnavailable)?;
        let runtime_db = resolve_runtime_db(std::env::var_os("AGENT_RUNTIME_DB"), &data_root)?;
        let desktop_tasks_dir = data_root.join(DEFAULT_TASKS_DIR_NAME);
        Ok(Self {
            command: node_program(std::env::var_os("AGENT_NODE_PATH")),
            args: vec![
                "--env-file-if-exists=.env".into(),
                "--import".into(),
                "tsx".into(),
                SIDECAR_SCRIPT.into(),
            ],
            cwd: Some(crate::project_root().join("packages/agent-runtime")),
            runtime_db: Some(runtime_db),
            desktop_tasks_dir: Some(desktop_tasks_dir),
            ready_timeout: DEFAULT_READY_TIMEOUT,
            request_timeout: DEFAULT_REQUEST_TIMEOUT,
            max_requests_per_session: DEFAULT_MAX_REQUESTS_PER_SESSION,
        })
    }
}

/// An empty `AGENT_NODE_PATH` counts as unset, matching `agent_task.rs`.
fn node_program(value: Option<OsString>) -> OsString {
    value
        .filter(|path| !path.is_empty())
        .unwrap_or_else(|| "node".into())
}

/// Resolves `AGENT_RUNTIME_DB` against the app working directory (since the sidecar runs with
/// `cwd = packages/agent-runtime`). Empty or whitespace-only values fall back to
/// `<data_root>/runtime/agent-runtime.sqlite`. `:memory:` is preserved verbatim.
pub(crate) fn resolve_runtime_db(
    override_value: Option<OsString>,
    data_root: &Path,
) -> Result<PathBuf, SidecarError> {
    if let Some(raw) = override_value {
        match raw.to_str() {
            Some(text) => {
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    if trimmed == ":memory:" {
                        return Ok(PathBuf::from(":memory:"));
                    }
                    return std::path::absolute(trimmed)
                        .map_err(|_| SidecarError::DataDirUnavailable);
                }
            }
            None if !raw.is_empty() => {
                return std::path::absolute(raw).map_err(|_| SidecarError::DataDirUnavailable);
            }
            None => {}
        }
    }
    Ok(data_root.join(DEFAULT_DB_RELATIVE_PATH))
}

fn is_valid_request_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn is_reserved_auto_request_id(id: &str) -> bool {
    id.starts_with(AUTO_REQUEST_ID_PREFIX)
}

fn is_valid_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    bytes.iter().enumerate().all(|(idx, &b)| match idx {
        8 | 13 | 18 | 23 => b == b'-',
        _ => b.is_ascii_hexdigit(),
    })
}

fn validate_task_inputs(inputs: &Value) -> Result<(), SidecarError> {
    let obj = inputs
        .as_object()
        .ok_or_else(|| SidecarError::InvalidRequest("inputs는 객체여야 합니다.".into()))?;
    for (key, value) in obj {
        if key.encode_utf16().count() > MAX_INPUT_KEY_CHARS {
            return Err(SidecarError::InvalidRequest(format!(
                "inputs 키 길이는 {MAX_INPUT_KEY_CHARS}자 이하여야 합니다."
            )));
        }
        let text = value.as_str().ok_or_else(|| {
            SidecarError::InvalidRequest(format!("inputs.{key} 값은 문자열이어야 합니다."))
        })?;
        if text.encode_utf16().count() > MAX_INPUT_VALUE_CHARS {
            return Err(SidecarError::InvalidRequest(format!(
                "inputs.{key} 길이는 {MAX_INPUT_VALUE_CHARS}자 이하여야 합니다."
            )));
        }
    }
    Ok(())
}

fn encode_frame(value: &Value, max_bytes: usize) -> Result<Vec<u8>, SidecarError> {
    let mut bytes = serde_json::to_vec(value)
        .map_err(|e| SidecarError::InvalidRequest(format!("JSON 직렬화 실패: {e}")))?;
    if bytes.len() > max_bytes {
        return Err(SidecarError::FrameTooLarge);
    }
    if bytes.contains(&b'\n') {
        return Err(SidecarError::InvalidRequest(
            "프레임 내부에 줄바꿈 문자를 포함할 수 없습니다.".into(),
        ));
    }
    bytes.push(b'\n');
    Ok(bytes)
}

/// Reads one LF-delimited frame without allocating past `max_bytes`.
/// When a line exceeds `max_bytes`, the remainder is drained up to `\n` (or EOF)
/// and `SidecarError::FrameTooLarge` is returned.
fn read_frame<R: BufRead>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>, SidecarError> {
    let mut buf = Vec::new();
    let mut seen_any = false;
    let mut oversized = false;

    loop {
        let available = reader
            .fill_buf()
            .map_err(|e| SidecarError::Io(e.to_string()))?;
        if available.is_empty() {
            if oversized {
                return Err(SidecarError::FrameTooLarge);
            }
            if !seen_any {
                return Ok(None);
            }
            return Ok(Some(buf));
        }
        seen_any = true;

        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            if !oversized {
                if buf.len() + pos > max_bytes {
                    oversized = true;
                    buf.clear();
                } else {
                    buf.extend_from_slice(&available[..pos]);
                }
            }
            reader.consume(pos + 1);
            return if oversized {
                Err(SidecarError::FrameTooLarge)
            } else {
                Ok(Some(buf))
            };
        }

        let len = available.len();
        if !oversized {
            if buf.len() + len > max_bytes {
                oversized = true;
                buf.clear();
            } else {
                buf.extend_from_slice(available);
            }
        }
        reader.consume(len);
    }
}

#[derive(Debug, PartialEq)]
enum InboundMessage {
    Ready {
        methods: Vec<String>,
    },
    Event(StepStatusEvent),
    ResponseOk {
        request_id: String,
        data: Value,
    },
    ResponseErr {
        request_id: Option<String>,
        code: String,
        message: String,
    },
}

fn parse_inbound_message(bytes: &[u8]) -> Result<InboundMessage, SidecarError> {
    let text = std::str::from_utf8(bytes).map_err(|_| SidecarError::InvalidUtf8)?;
    let value: Value = serde_json::from_str(text).map_err(|_| SidecarError::InvalidJson)?;
    let obj = value
        .as_object()
        .ok_or_else(|| SidecarError::InvalidProtocol("최상위 JSON은 객체여야 합니다.".into()))?;

    let version = obj
        .get("protocolVersion")
        .and_then(Value::as_u64)
        .ok_or_else(|| {
            SidecarError::InvalidProtocol("protocolVersion이 누락되었거나 정수가 아닙니다.".into())
        })?;
    if version != PROTOCOL_VERSION {
        return Err(SidecarError::InvalidProtocol(format!(
            "지원하지 않는 protocolVersion: {version}"
        )));
    }

    let msg_type = obj
        .get("type")
        .and_then(Value::as_str)
        .ok_or_else(|| SidecarError::InvalidProtocol("type 필드가 누락되었습니다.".into()))?;

    match msg_type {
        "ready" => {
            let methods_val = obj
                .get("methods")
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    SidecarError::InvalidProtocol("ready.methods가 배열이 아닙니다.".into())
                })?;
            let mut methods = Vec::with_capacity(methods_val.len());
            for item in methods_val {
                let name = item.as_str().ok_or_else(|| {
                    SidecarError::InvalidProtocol("ready.methods 항목은 문자열이어야 합니다.".into())
                })?;
                methods.push(name.to_owned());
            }
            Ok(InboundMessage::Ready { methods })
        }
        "event" => {
            let event = obj.get("event").and_then(Value::as_str).ok_or_else(|| {
                SidecarError::InvalidProtocol("event.event 필드가 누락되었습니다.".into())
            })?;
            if event != "step.status" {
                return Err(SidecarError::InvalidProtocol(format!(
                    "알 수 없는 이벤트 종류: {event}"
                )));
            }
            let request_id = required_str(obj, "requestId", "event.requestId")?;
            let step_id = required_str(obj, "stepId", "event.stepId")?;
            let status = required_str(obj, "status", "event.status")?;
            let run_id = optional_str(obj, "runId", "event.runId")?;
            let sequence = optional_u64(obj, "sequence", "event.sequence")?;
            let reason = optional_str(obj, "reason", "event.reason")?;
            let reused = optional_bool(obj, "reused", "event.reused")?;
            let mut extra = Map::new();
            for (k, v) in obj {
                if !matches!(
                    k.as_str(),
                    "protocolVersion"
                        | "type"
                        | "event"
                        | "requestId"
                        | "stepId"
                        | "status"
                        | "runId"
                        | "sequence"
                        | "reason"
                        | "reused"
                ) {
                    extra.insert(k.clone(), v.clone());
                }
            }
            Ok(InboundMessage::Event(StepStatusEvent {
                request_id,
                step_id,
                status,
                run_id,
                sequence,
                reason,
                reused,
                extra,
            }))
        }
        "response" => {
            let request_id = match obj.get("requestId") {
                Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
                Some(Value::Null) => None,
                _ => {
                    return Err(SidecarError::InvalidProtocol(
                        "response.requestId는 문자열 또는 null이어야 합니다.".into(),
                    ));
                }
            };
            let ok = obj.get("ok").and_then(Value::as_bool).ok_or_else(|| {
                SidecarError::InvalidProtocol("response.ok가 불리언이 아닙니다.".into())
            })?;
            if ok {
                let request_id = request_id.ok_or_else(|| {
                    SidecarError::InvalidProtocol("성공 응답의 requestId는 null일 수 없습니다.".into())
                })?;
                let data = obj.get("data").cloned().ok_or_else(|| {
                    SidecarError::InvalidProtocol("성공 응답의 data 필드가 누락되었습니다.".into())
                })?;
                Ok(InboundMessage::ResponseOk { request_id, data })
            } else {
                let error_obj = obj
                    .get("error")
                    .and_then(Value::as_object)
                    .ok_or_else(|| {
                        SidecarError::InvalidProtocol(
                            "오류 응답의 error 필드가 객체가 아닙니다.".into(),
                        )
                    })?;
                let code = required_str(error_obj, "code", "error.code")?;
                let message = required_str(error_obj, "message", "error.message")?;
                Ok(InboundMessage::ResponseErr {
                    request_id,
                    code,
                    message,
                })
            }
        }
        other => Err(SidecarError::InvalidProtocol(format!(
            "알 수 없는 메시지 type: {other}"
        ))),
    }
}

fn required_str(
    obj: &Map<String, Value>,
    key: &str,
    label: &str,
) -> Result<String, SidecarError> {
    obj.get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| SidecarError::InvalidProtocol(format!("{label} 필드가 문자열이 아닙니다.")))
}

fn optional_str(
    obj: &Map<String, Value>,
    key: &str,
    label: &str,
) -> Result<Option<String>, SidecarError> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => Err(SidecarError::InvalidProtocol(format!(
            "{label} 필드가 문자열이 아닙니다."
        ))),
    }
}

fn optional_u64(
    obj: &Map<String, Value>,
    key: &str,
    label: &str,
) -> Result<Option<u64>, SidecarError> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => n
            .as_u64()
            .map(Some)
            .ok_or_else(|| SidecarError::InvalidProtocol(format!("{label} 필드가 정수가 아닙니다."))),
        Some(_) => Err(SidecarError::InvalidProtocol(format!(
            "{label} 필드가 정수가 아닙니다."
        ))),
    }
}

fn optional_bool(
    obj: &Map<String, Value>,
    key: &str,
    label: &str,
) -> Result<Option<bool>, SidecarError> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(_) => Err(SidecarError::InvalidProtocol(format!(
            "{label} 필드가 불리언이 아닙니다."
        ))),
    }
}

struct SessionState {
    ready: bool,
    ready_methods: Vec<String>,
    requests_sent: u64,
    failed: Option<SidecarError>,
    pending: HashMap<String, Sender<Result<Value, SidecarError>>>,
}

struct SessionShared {
    state: Mutex<SessionState>,
    cond: Condvar,
    event_sink: Option<EventSink>,
}

impl SessionShared {
    fn new(event_sink: Option<EventSink>) -> Self {
        Self {
            state: Mutex::new(SessionState {
                ready: false,
                ready_methods: Vec::new(),
                requests_sent: 0,
                failed: None,
                pending: HashMap::new(),
            }),
            cond: Condvar::new(),
            event_sink,
        }
    }

    fn is_usable(&self) -> bool {
        let state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.ready && state.failed.is_none()
    }

    fn failure(&self) -> Option<SidecarError> {
        let state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.failed.clone()
    }

    fn fail_all(&self, err: SidecarError) {
        let waiters: Vec<Sender<Result<Value, SidecarError>>> = {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if state.failed.is_none() {
                state.failed = Some(err.clone());
            }
            let effective = state.failed.clone().unwrap_or_else(|| err.clone());
            let drained: Vec<_> = state.pending.drain().map(|(_, tx)| tx).collect();
            self.cond.notify_all();
            for tx in &drained {
                let _ = tx.send(Err(effective.clone()));
            }
            drained
        };
        drop(waiters);
    }

    fn wait_ready(
        &self,
        timeout: Duration,
        shutting_down: &AtomicBool,
    ) -> Result<Vec<String>, SidecarError> {
        let deadline = Instant::now() + timeout;
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if let Some(err) = state.failed.clone() {
                return Err(err);
            }
            if state.ready {
                return Ok(state.ready_methods.clone());
            }
            if shutting_down.load(Ordering::SeqCst) {
                let err = SidecarError::Shutdown;
                state.failed = Some(err.clone());
                self.cond.notify_all();
                return Err(err);
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                let err = SidecarError::Timeout;
                state.failed = Some(err.clone());
                self.cond.notify_all();
                return Err(err);
            }
            let wait_for = remaining.min(READY_POLL_INTERVAL);
            let (guard, _) = self
                .cond
                .wait_timeout(state, wait_for)
                .unwrap_or_else(|e| e.into_inner());
            state = guard;
        }
    }

    fn wait_until_drained_or_failed(&self, deadline: Instant) -> Result<(), SidecarError> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if state.failed.is_some() || state.pending.is_empty() {
                return Ok(());
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(SidecarError::Timeout);
            }
            let (guard, result) = self
                .cond
                .wait_timeout(state, remaining)
                .unwrap_or_else(|e| e.into_inner());
            state = guard;
            if result.timed_out() && state.failed.is_none() && !state.pending.is_empty() {
                return Err(SidecarError::Timeout);
            }
        }
    }
}

enum WriteCommand {
    Frame {
        bytes: Vec<u8>,
        done: Sender<Result<(), SidecarError>>,
    },
    Close,
}

fn write_loop(mut stdin: ChildStdin, rx: mpsc::Receiver<WriteCommand>, shared: Arc<SessionShared>) {
    while let Ok(cmd) = rx.recv() {
        match cmd {
            WriteCommand::Frame { bytes, done } => {
                let result = stdin
                    .write_all(&bytes)
                    .and_then(|()| stdin.flush())
                    .map_err(|e| SidecarError::Io(e.to_string()));
                let failed = result.is_err();
                let _ = done.send(result);
                if failed {
                    shared.fail_all(SidecarError::ProcessExited);
                    return;
                }
            }
            WriteCommand::Close => {
                // Dropping `stdin` on return sends EOF so sidecar.ts closes SQLite cleanly.
                return;
            }
        }
    }
}

struct Session {
    writer_tx: Mutex<Option<Sender<WriteCommand>>>,
    child: Mutex<Option<Child>>,
    shared: Arc<SessionShared>,
    reader: Mutex<Option<JoinHandle<()>>>,
    writer: Mutex<Option<JoinHandle<()>>>,
    max_requests_per_session: u64,
}

impl Session {
    fn spawn(
        config: &SidecarConfig,
        event_sink: Option<EventSink>,
        shutting_down: &AtomicBool,
    ) -> Result<Arc<Self>, SidecarError> {
        let mut command = Command::new(&config.command);
        command.args(&config.args);
        if let Some(cwd) = &config.cwd {
            command.current_dir(cwd);
        }
        if let Some(tasks_dir) = &config.desktop_tasks_dir {
            std::fs::create_dir_all(tasks_dir).map_err(|e| {
                SidecarError::SpawnFailed(format!("앱 데이터 폴더를 만들 수 없습니다: {e}"))
            })?;
            command.env("AGENT_DESKTOP_TASKS_DIR", tasks_dir);
        }
        if let Some(db_path) = &config.runtime_db {
            if db_path != Path::new(":memory:")
                && let Some(parent) = db_path.parent()
                && !parent.as_os_str().is_empty()
            {
                std::fs::create_dir_all(parent)
                    .map_err(|e| SidecarError::SpawnFailed(format!("DB 폴더 생성 실패: {e}")))?;
            }
            command.env("AGENT_RUNTIME_DB", db_path);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| {
                SidecarError::SpawnFailed(format!(
                    "Node 24 설치와 AGENT_NODE_PATH를 확인하세요 ({e})."
                ))
            })?;

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| SidecarError::SpawnFailed("stdin 파이프 생성 실패".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| SidecarError::SpawnFailed("stdout 파이프 생성 실패".into()))?;

        let shared = Arc::new(SessionShared::new(event_sink));
        let (writer_tx, writer_rx) = mpsc::channel();
        let writer_shared = Arc::clone(&shared);
        let writer = thread::Builder::new()
            .name("sidecar-writer".into())
            .spawn(move || write_loop(stdin, writer_rx, writer_shared))
            .map_err(|e| SidecarError::SpawnFailed(format!("송신 스레드 시작 실패: {e}")))?;

        let reader_shared = Arc::clone(&shared);
        let reader = thread::Builder::new()
            .name("sidecar-reader".into())
            .spawn(move || read_loop(stdout, reader_shared))
            .map_err(|e| SidecarError::SpawnFailed(format!("수신 스레드 시작 실패: {e}")))?;

        let max_requests = if config.max_requests_per_session == 0 {
            DEFAULT_MAX_REQUESTS_PER_SESSION
        } else {
            config.max_requests_per_session.min(HARD_SESSION_LIMIT)
        };

        let session = Arc::new(Self {
            writer_tx: Mutex::new(Some(writer_tx)),
            child: Mutex::new(Some(child)),
            shared,
            reader: Mutex::new(Some(reader)),
            writer: Mutex::new(Some(writer)),
            max_requests_per_session: max_requests,
        });

        if let Err(err) = session.shared.wait_ready(config.ready_timeout, shutting_down) {
            let graceful = matches!(err, SidecarError::Shutdown);
            session.terminate(err.clone(), graceful);
            return Err(err);
        }

        Ok(session)
    }

    /// Terminates the sidecar without blocking on any stdin write lock.
    /// When `graceful` is true, requests stdin EOF and waits briefly before force-killing.
    fn terminate(&self, reason: SidecarError, graceful: bool) {
        self.shared.fail_all(reason);
        {
            let mut tx = self.writer_tx.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(sender) = tx.take() {
                let _ = sender.send(WriteCommand::Close);
            }
        }
        if let Some(mut child) = self.child.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let exited = if graceful {
                let deadline = Instant::now() + SHUTDOWN_GRACE_TIMEOUT;
                loop {
                    match child.try_wait() {
                        Ok(Some(_)) => break true,
                        Ok(None) if Instant::now() < deadline => {
                            thread::sleep(Duration::from_millis(15));
                        }
                        _ => break false,
                    }
                }
            } else {
                false
            };
            if !exited {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        // After child exit/kill, both stdin and stdout pipes are broken so reader & writer exit promptly.
        if let Some(handle) = self.writer.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = handle.join();
        }
        if let Some(handle) = self.reader.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = handle.join();
        }
    }

    fn send_bytes_with_deadline(&self, bytes: Vec<u8>, deadline: Instant) -> Result<(), SidecarError> {
        let (done_tx, done_rx) = mpsc::channel();
        {
            let tx_guard = self.writer_tx.lock().unwrap_or_else(|e| e.into_inner());
            let Some(sender) = tx_guard.as_ref() else {
                return Err(self.shared.failure().unwrap_or(SidecarError::ProcessExited));
            };
            if sender.send(WriteCommand::Frame { bytes, done: done_tx }).is_err() {
                return Err(self.shared.failure().unwrap_or(SidecarError::ProcessExited));
            }
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(SidecarError::Timeout);
        }
        match done_rx.recv_timeout(remaining) {
            Ok(result) => result,
            Err(RecvTimeoutError::Disconnected) => {
                Err(self.shared.failure().unwrap_or(SidecarError::ProcessExited))
            }
            Err(RecvTimeoutError::Timeout) => Err(SidecarError::Timeout),
        }
    }
}

fn read_loop<R: std::io::Read>(stdout: R, shared: Arc<SessionShared>) {
    let mut reader = BufReader::new(stdout);
    loop {
        match read_frame(&mut reader, MAX_RESPONSE_BYTES) {
            Ok(None) => {
                shared.fail_all(SidecarError::ProcessExited);
                return;
            }
            Ok(Some(bytes)) => {
                let message = match parse_inbound_message(&bytes) {
                    Ok(msg) => msg,
                    Err(err) => {
                        shared.fail_all(err);
                        return;
                    }
                };
                match message {
                    InboundMessage::Ready { methods } => {
                        let mut state = shared.state.lock().unwrap_or_else(|e| e.into_inner());
                        if state.ready {
                            drop(state);
                            shared.fail_all(SidecarError::InvalidProtocol(
                                "중복 ready 메시지를 수신했습니다.".into(),
                            ));
                            return;
                        }
                        state.ready = true;
                        state.ready_methods = methods;
                        shared.cond.notify_all();
                    }
                    InboundMessage::Event(event) => {
                        let ready = shared
                            .state
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .ready;
                        if !ready {
                            shared.fail_all(SidecarError::InvalidProtocol(
                                "ready 이전에 event 메시지를 수신했습니다.".into(),
                            ));
                            return;
                        }
                        if let Some(sink) = &shared.event_sink {
                            sink(event);
                        }
                    }
                    InboundMessage::ResponseOk { request_id, data } => {
                        let waiter = {
                            let mut state = shared.state.lock().unwrap_or_else(|e| e.into_inner());
                            if !state.ready {
                                drop(state);
                                shared.fail_all(SidecarError::InvalidProtocol(
                                    "ready 이전에 response 메시지를 수신했습니다.".into(),
                                ));
                                return;
                            }
                            let removed = state.pending.remove(&request_id);
                            if state.pending.is_empty() {
                                shared.cond.notify_all();
                            }
                            removed
                        };
                        if let Some(tx) = waiter {
                            let _ = tx.send(Ok(data));
                        }
                    }
                    InboundMessage::ResponseErr {
                        request_id: Some(request_id),
                        code,
                        message,
                    } => {
                        let waiter = {
                            let mut state = shared.state.lock().unwrap_or_else(|e| e.into_inner());
                            if !state.ready {
                                drop(state);
                                shared.fail_all(SidecarError::InvalidProtocol(
                                    "ready 이전에 response 메시지를 수신했습니다.".into(),
                                ));
                                return;
                            }
                            let removed = state.pending.remove(&request_id);
                            if state.pending.is_empty() {
                                shared.cond.notify_all();
                            }
                            removed
                        };
                        if let Some(tx) = waiter {
                            let _ = tx.send(Err(SidecarError::Remote { code, message }));
                        }
                    }
                    InboundMessage::ResponseErr {
                        request_id: None,
                        code,
                        message,
                    } => {
                        shared.fail_all(SidecarError::Remote { code, message });
                        return;
                    }
                }
            }
            Err(err) => {
                shared.fail_all(err);
                return;
            }
        }
    }
}

enum ConfigSource {
    Static(SidecarConfig),
    LazyApp {
        data_root: Result<PathBuf, &'static str>,
    },
}

pub struct SidecarManager {
    config: ConfigSource,
    session: Mutex<Option<Arc<Session>>>,
    lifecycle: Mutex<()>,
    active_request_id: Mutex<Option<String>>,
    last_timed_out_request_id: Mutex<Option<String>>,
    next_request_id: AtomicU64,
    spawn_count: AtomicU64,
    shutting_down: AtomicBool,
    event_sink: RwLock<Option<EventSink>>,
}

struct ActiveRunGuard<'a> {
    slot: &'a Mutex<Option<String>>,
    request_id: String,
}

impl Drop for ActiveRunGuard<'_> {
    fn drop(&mut self) {
        let mut active = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        if active.as_deref() == Some(self.request_id.as_str()) {
            *active = None;
        }
    }
}

impl SidecarManager {
    pub fn with_config(config: SidecarConfig) -> Self {
        Self {
            config: ConfigSource::Static(config),
            session: Mutex::new(None),
            lifecycle: Mutex::new(()),
            active_request_id: Mutex::new(None),
            last_timed_out_request_id: Mutex::new(None),
            next_request_id: AtomicU64::new(1),
            spawn_count: AtomicU64::new(0),
            shutting_down: AtomicBool::new(false),
            event_sink: RwLock::new(None),
        }
    }

    pub fn for_app<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Self {
        Self {
            config: ConfigSource::LazyApp {
                data_root: crate::data_root(app),
            },
            session: Mutex::new(None),
            lifecycle: Mutex::new(()),
            active_request_id: Mutex::new(None),
            last_timed_out_request_id: Mutex::new(None),
            next_request_id: AtomicU64::new(1),
            spawn_count: AtomicU64::new(0),
            shutting_down: AtomicBool::new(false),
            event_sink: RwLock::new(None),
        }
    }

    pub fn set_event_sink(&self, sink: Option<EventSink>) {
        let mut guard = self.event_sink.write().unwrap_or_else(|e| e.into_inner());
        *guard = sink;
    }

    pub fn spawn_count(&self) -> u64 {
        self.spawn_count.load(Ordering::SeqCst)
    }

    pub fn active_request_id(&self) -> Option<String> {
        self.active_request_id
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    fn next_id(&self) -> String {
        let seq = self.next_request_id.fetch_add(1, Ordering::SeqCst);
        format!("{AUTO_REQUEST_ID_PREFIX}{seq}")
    }

    /// Starts a `task.run` execution (Contract 3.9) while tracking the active `requestId` so
    /// concurrent `cancel_run` calls can target it and overlapping starts are rejected with `BUSY`.
    /// Caller-supplied `request_id` values must not start with `AUTO_REQUEST_ID_PREFIX` so they
    /// never collide with internally generated IDs. Returns `(request_id, response_data)`.
    pub fn start_run(
        &self,
        request_id: Option<String>,
        task_id: &str,
        inputs: Value,
    ) -> Result<(String, Value), SidecarError> {
        if self.shutting_down.load(Ordering::SeqCst) {
            return Err(SidecarError::Shutdown);
        }
        if !is_valid_uuid(task_id) {
            return Err(SidecarError::InvalidRequest(format!(
                "유효하지 않은 taskId(UUID 필요): {task_id}"
            )));
        }
        validate_task_inputs(&inputs)?;
        let req_id = match request_id {
            Some(id) if !is_valid_request_id(&id) => {
                return Err(SidecarError::InvalidRequest(format!(
                    "유효하지 않은 requestId: {id}"
                )));
            }
            Some(id) if is_reserved_auto_request_id(&id) => {
                return Err(SidecarError::InvalidRequest(format!(
                    "예약된 접두사({AUTO_REQUEST_ID_PREFIX})를 사용하는 requestId는 지정할 수 없습니다: {id}"
                )));
            }
            Some(id) => id,
            None => self.next_id(),
        };
        {
            let mut active = self
                .active_request_id
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if active.is_some() {
                return Err(SidecarError::Busy);
            }
            *active = Some(req_id.clone());
        }
        {
            let mut timed_out = self
                .last_timed_out_request_id
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            *timed_out = None;
        }
        let _guard = ActiveRunGuard {
            slot: &self.active_request_id,
            request_id: req_id.clone(),
        };
        let params = json!({
            "taskId": task_id,
            "inputs": inputs,
        });
        match self.request_with_id(&req_id, "task.run", params) {
            Ok(data) => Ok((req_id, data)),
            Err(SidecarError::Timeout) => {
                let mut timed_out = self
                    .last_timed_out_request_id
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                *timed_out = Some(req_id);
                Err(SidecarError::Timeout)
            }
            Err(err) => Err(err),
        }
    }

    /// Sends `run.cancel` for the specified `target_request_id` (or the currently active /
    /// last timed-out run when `None`). Returns `NOT_RUNNING` immediately when no sidecar
    /// session is ready so idle or mid-startup cancel calls never spawn or block on startup.
    /// Once a session is usable, cancellation is forwarded to Runtime—even after a local
    /// `TIMEOUT`—and Runtime's response is returned verbatim.
    pub fn cancel_run(&self, target_request_id: Option<String>) -> Result<Value, SidecarError> {
        if self.shutting_down.load(Ordering::SeqCst) {
            return Err(SidecarError::Shutdown);
        }
        let target = match target_request_id {
            Some(id) if is_valid_request_id(&id) => id,
            Some(id) => {
                return Err(SidecarError::InvalidRequest(format!(
                    "유효하지 않은 targetRequestId: {id}"
                )));
            }
            None => self
                .active_request_id()
                .or_else(|| {
                    self.last_timed_out_request_id
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .clone()
                })
                .ok_or(SidecarError::NotRunning)?,
        };
        let session = {
            let guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
            match guard.as_ref() {
                Some(existing) if existing.shared.is_usable() => Arc::clone(existing),
                _ => return Err(SidecarError::NotRunning),
            }
        };
        self.request_on_session(
            &session,
            &self.next_id(),
            "run.cancel",
            json!({ "targetRequestId": target }),
        )
    }

    fn resolved_config(&self) -> Result<SidecarConfig, SidecarError> {
        match &self.config {
            ConfigSource::Static(cfg) => Ok(cfg.clone()),
            ConfigSource::LazyApp { data_root } => SidecarConfig::for_runtime(data_root.clone()),
        }
    }

    fn request_timeout(&self) -> Duration {
        match &self.config {
            ConfigSource::Static(cfg) => cfg.request_timeout,
            ConfigSource::LazyApp { .. } => DEFAULT_REQUEST_TIMEOUT,
        }
    }

    fn ensure_session(&self) -> Result<Arc<Session>, SidecarError> {
        if self.shutting_down.load(Ordering::SeqCst) {
            return Err(SidecarError::Shutdown);
        }
        {
            let guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(existing) = guard.as_ref()
                && existing.shared.is_usable()
            {
                return Ok(Arc::clone(existing));
            }
        }

        let _life = self.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
        if self.shutting_down.load(Ordering::SeqCst) {
            return Err(SidecarError::Shutdown);
        }
        let stale = {
            let mut guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(existing) = guard.as_ref()
                && existing.shared.is_usable()
            {
                return Ok(Arc::clone(existing));
            }
            guard.take()
        };
        if let Some(old) = stale {
            old.terminate(SidecarError::ProcessExited, false);
        }

        let config = self.resolved_config()?;
        let event_sink = self
            .event_sink
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let spawned = Session::spawn(&config, event_sink, &self.shutting_down)?;
        self.spawn_count.fetch_add(1, Ordering::SeqCst);

        let mut guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        if self.shutting_down.load(Ordering::SeqCst) {
            drop(guard);
            spawned.terminate(SidecarError::Shutdown, true);
            return Err(SidecarError::Shutdown);
        }
        *guard = Some(Arc::clone(&spawned));
        Ok(spawned)
    }

    fn invalidate_if_same(&self, session: &Arc<Session>, reason: SidecarError, graceful: bool) {
        let mut guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(current) = guard.as_ref()
            && Arc::ptr_eq(current, session)
        {
            let old = guard.take().expect("checked Some");
            drop(guard);
            old.terminate(reason, graceful);
        }
    }

    pub fn request(&self, method: &str, params: Value) -> Result<Value, SidecarError> {
        let request_id = self.next_id();
        self.request_with_id(&request_id, method, params)
    }

    pub fn request_with_id(
        &self,
        request_id: &str,
        method: &str,
        params: Value,
    ) -> Result<Value, SidecarError> {
        if self.shutting_down.load(Ordering::SeqCst) {
            return Err(SidecarError::Shutdown);
        }
        if !is_valid_request_id(request_id) {
            return Err(SidecarError::InvalidRequest(format!(
                "유효하지 않은 requestId: {request_id}"
            )));
        }
        if method.trim().is_empty() {
            return Err(SidecarError::InvalidRequest(
                "method는 비어 있을 수 없습니다.".into(),
            ));
        }
        let envelope = json!({
            "protocolVersion": PROTOCOL_VERSION,
            "requestId": request_id,
            "method": method,
            "params": params,
        });
        let frame = encode_frame(&envelope, MAX_REQUEST_BYTES)?;
        let deadline = Instant::now() + self.request_timeout();

        let mut retries = 0u8;
        let (session, rx) = loop {
            let session = self.ensure_session()?;
            let registered = {
                let mut state = session.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(err) = state.failed.clone() {
                    RegisterOutcome::Failed(err)
                } else if !state.ready_methods.iter().any(|m| m == method) {
                    return Err(SidecarError::InvalidRequest(format!(
                        "Sidecar가 지원하지 않는 메서드: {method}"
                    )));
                } else if state.pending.contains_key(request_id) {
                    return Err(SidecarError::InvalidRequest(format!(
                        "이미 대기 중인 requestId입니다: {request_id}"
                    )));
                } else {
                    let at_soft_limit = state.requests_sent >= session.max_requests_per_session;
                    let can_use_cancel_reserve =
                        method == "run.cancel" && state.requests_sent < HARD_SESSION_LIMIT;
                    if at_soft_limit && !can_use_cancel_reserve {
                        if state.pending.is_empty() {
                            RegisterOutcome::Recycle
                        } else {
                            RegisterOutcome::WaitDrain
                        }
                    } else {
                        let (tx, rx) = mpsc::channel();
                        state.pending.insert(request_id.to_owned(), tx);
                        state.requests_sent += 1;
                        RegisterOutcome::Ready(rx)
                    }
                }
            };
            match registered {
                RegisterOutcome::Ready(rx) => break (session, rx),
                RegisterOutcome::Recycle => {
                    self.invalidate_if_same(&session, SidecarError::Shutdown, true);
                }
                RegisterOutcome::WaitDrain => {
                    session.shared.wait_until_drained_or_failed(deadline)?;
                }
                RegisterOutcome::Failed(err) => {
                    if retries == 0 && !self.shutting_down.load(Ordering::SeqCst) {
                        retries += 1;
                        self.invalidate_if_same(&session, err, false);
                    } else {
                        return Err(err);
                    }
                }
            }
        };

        self.send_and_await(&session, request_id, frame, deadline, rx)
    }

    pub fn shutdown(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        let _life = self.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
        let session = {
            let mut guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
            guard.take()
        };
        if let Some(session) = session {
            session.terminate(SidecarError::Shutdown, true);
        }
        let mut active = self
            .active_request_id
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *active = None;
        let mut timed_out = self
            .last_timed_out_request_id
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *timed_out = None;
    }

    /// Sends a request on an already-ready session without spawning or recycling.
    /// Used by `cancel_run` so it never blocks on startup or creates an idle sidecar.
    fn request_on_session(
        &self,
        session: &Arc<Session>,
        request_id: &str,
        method: &str,
        params: Value,
    ) -> Result<Value, SidecarError> {
        let envelope = json!({
            "protocolVersion": PROTOCOL_VERSION,
            "requestId": request_id,
            "method": method,
            "params": params,
        });
        let frame = encode_frame(&envelope, MAX_REQUEST_BYTES)?;
        let deadline = Instant::now() + self.request_timeout();
        let rx = {
            let mut state = session.shared.state.lock().unwrap_or_else(|e| e.into_inner());
            if state.failed.is_some() || !state.ready {
                return Err(SidecarError::NotRunning);
            }
            if !state.ready_methods.iter().any(|m| m == method) {
                return Err(SidecarError::InvalidRequest(format!(
                    "Sidecar가 지원하지 않는 메서드: {method}"
                )));
            }
            if state.pending.contains_key(request_id) {
                return Err(SidecarError::InvalidRequest(format!(
                    "이미 대기 중인 requestId입니다: {request_id}"
                )));
            }
            let can_use_cancel_reserve =
                method == "run.cancel" && state.requests_sent < HARD_SESSION_LIMIT;
            if state.requests_sent >= session.max_requests_per_session && !can_use_cancel_reserve {
                return Err(SidecarError::Remote {
                    code: "SESSION_LIMIT".into(),
                    message: "처리한 요청이 1,000개입니다. 프로세스를 새로 시작하세요.".into(),
                });
            }
            let (tx, rx) = mpsc::channel();
            state.pending.insert(request_id.to_owned(), tx);
            state.requests_sent += 1;
            rx
        };
        self.send_and_await(session, request_id, frame, deadline, rx)
    }

    fn send_and_await(
        &self,
        session: &Arc<Session>,
        request_id: &str,
        frame: Vec<u8>,
        deadline: Instant,
        rx: mpsc::Receiver<Result<Value, SidecarError>>,
    ) -> Result<Value, SidecarError> {
        if let Err(err) = session.send_bytes_with_deadline(frame, deadline) {
            {
                let mut state = session.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                state.pending.remove(request_id);
                if state.pending.is_empty() {
                    session.shared.cond.notify_all();
                }
            }
            let effective = session.shared.failure().unwrap_or(err);
            // Force-kill immediately on write timeout or broken pipe so wedged writers unblock.
            self.invalidate_if_same(session, effective.clone(), false);
            return Err(effective);
        }

        let remaining = deadline.saturating_duration_since(Instant::now());
        match rx.recv_timeout(remaining) {
            Ok(result) => result,
            Err(RecvTimeoutError::Disconnected) => Err(session
                .shared
                .failure()
                .unwrap_or(SidecarError::ProcessExited)),
            Err(RecvTimeoutError::Timeout) => {
                let mut state = session.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                state.pending.remove(request_id);
                if state.pending.is_empty() {
                    session.shared.cond.notify_all();
                }
                Err(SidecarError::Timeout)
            }
        }
    }
}

enum RegisterOutcome {
    Ready(mpsc::Receiver<Result<Value, SidecarError>>),
    Recycle,
    WaitDrain,
    Failed(SidecarError),
}

impl Drop for SidecarManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
#[path = "sidecar_tests.rs"]
mod tests;
