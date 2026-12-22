//! Persistent Node.js Runtime Sidecar client (Protocol v1).
//!
//! Manages a single child process speaking newline-delimited JSON (NDJSON, max 65,536 bytes per
//! line) over stdin/stdout. KAN-19 provides the lifecycle, framing, request/response correlation,
//! crash recovery, and shutdown cleanup; KAN-20 wires Tauri commands and `step.status` forwarding.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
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
pub const MAX_FRAME_BYTES: usize = 65_536;
pub const STEP_STATUS_EVENT: &str = "sidecar://step-status";
pub const DEFAULT_READY_TIMEOUT: Duration = Duration::from_secs(15);
pub const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(345);
const SHUTDOWN_GRACE_TIMEOUT: Duration = Duration::from_millis(500);
const DEFAULT_DB_RELATIVE_PATH: &str = "runtime/agent-runtime.sqlite";
const SIDECAR_SCRIPT: &str = "src/ipc/sidecar.ts";

pub const PROTOCOL_METHODS: [&str; 7] = [
    "run.start",
    "run.get",
    "run.list",
    "run.resume",
    "run.rerun",
    "run.approve",
    "run.cancel",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepStatusEvent {
    pub request_id: String,
    pub step_id: String,
    pub status: String,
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
                "Sidecar 메시지 크기가 제한({MAX_FRAME_BYTES}바이트)을 초과했습니다."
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
    pub ready_timeout: Duration,
    pub request_timeout: Duration,
}

impl SidecarConfig {
    pub fn for_runtime(data_root: Result<PathBuf, &'static str>) -> Result<Self, SidecarError> {
        let data_root = data_root.map_err(|_| SidecarError::DataDirUnavailable)?;
        let runtime_db =
            resolve_runtime_db(std::env::var_os("AGENT_RUNTIME_DB"), &data_root)?;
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
            ready_timeout: DEFAULT_READY_TIMEOUT,
            request_timeout: DEFAULT_REQUEST_TIMEOUT,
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
fn read_frame<R: BufRead>(reader: &mut R, max_bytes: usize) -> Result<Option<Vec<u8>>, SidecarError> {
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
        .ok_or_else(|| SidecarError::InvalidProtocol("protocolVersion이 누락되었거나 정수가 아닙니다.".into()))?;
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
                .ok_or_else(|| SidecarError::InvalidProtocol("ready.methods가 배열이 아닙니다.".into()))?;
            let mut methods = Vec::with_capacity(methods_val.len());
            for item in methods_val {
                let name = item
                    .as_str()
                    .ok_or_else(|| SidecarError::InvalidProtocol("ready.methods 항목은 문자열이어야 합니다.".into()))?;
                methods.push(name.to_owned());
            }
            Ok(InboundMessage::Ready { methods })
        }
        "event" => {
            let event = obj
                .get("event")
                .and_then(Value::as_str)
                .ok_or_else(|| SidecarError::InvalidProtocol("event.event 필드가 누락되었습니다.".into()))?;
            if event != "step.status" {
                return Err(SidecarError::InvalidProtocol(format!(
                    "알 수 없는 이벤트 종류: {event}"
                )));
            }
            let request_id = required_str(obj, "requestId", "event.requestId")?;
            let step_id = required_str(obj, "stepId", "event.stepId")?;
            let status = required_str(obj, "status", "event.status")?;
            Ok(InboundMessage::Event(StepStatusEvent {
                request_id,
                step_id,
                status,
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
            let ok = obj
                .get("ok")
                .and_then(Value::as_bool)
                .ok_or_else(|| SidecarError::InvalidProtocol("response.ok가 불리언이 아닙니다.".into()))?;
            if ok {
                let request_id = request_id.ok_or_else(|| {
                    SidecarError::InvalidProtocol("성공 응답의 requestId는 null일 수 없습니다.".into())
                })?;
                let data = obj
                    .get("data")
                    .cloned()
                    .ok_or_else(|| SidecarError::InvalidProtocol("성공 응답의 data 필드가 누락되었습니다.".into()))?;
                Ok(InboundMessage::ResponseOk { request_id, data })
            } else {
                let error_obj = obj
                    .get("error")
                    .and_then(Value::as_object)
                    .ok_or_else(|| SidecarError::InvalidProtocol("오류 응답의 error 필드가 객체가 아닙니다.".into()))?;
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
    obj: &serde_json::Map<String, Value>,
    key: &str,
    label: &str,
) -> Result<String, SidecarError> {
    obj.get(key)
        .and_then(Value::as_str)
        .map(str::to_owned)
        .ok_or_else(|| SidecarError::InvalidProtocol(format!("{label} 필드가 문자열이 아닙니다.")))
}

struct SessionState {
    ready: bool,
    ready_methods: Vec<String>,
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

    fn wait_ready(&self, timeout: Duration) -> Result<Vec<String>, SidecarError> {
        let deadline = Instant::now() + timeout;
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            if let Some(err) = state.failed.clone() {
                return Err(err);
            }
            if state.ready {
                return Ok(state.ready_methods.clone());
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                let err = SidecarError::Timeout;
                state.failed = Some(err.clone());
                self.cond.notify_all();
                return Err(err);
            }
            let (guard, result) = self
                .cond
                .wait_timeout(state, remaining)
                .unwrap_or_else(|e| e.into_inner());
            state = guard;
            if result.timed_out() && !state.ready && state.failed.is_none() {
                let err = SidecarError::Timeout;
                state.failed = Some(err.clone());
                self.cond.notify_all();
                return Err(err);
            }
        }
    }
}

struct Session {
    stdin: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    shared: Arc<SessionShared>,
    reader: Mutex<Option<JoinHandle<()>>>,
}

impl Session {
    fn spawn(config: &SidecarConfig, event_sink: Option<EventSink>) -> Result<Arc<Self>, SidecarError> {
        let mut command = Command::new(&config.command);
        command.args(&config.args);
        if let Some(cwd) = &config.cwd {
            command.current_dir(cwd);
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
        let reader_shared = Arc::clone(&shared);
        let reader = thread::Builder::new()
            .name("sidecar-reader".into())
            .spawn(move || read_loop(stdout, reader_shared))
            .map_err(|e| SidecarError::SpawnFailed(format!("수신 스레드 시작 실패: {e}")))?;

        let session = Arc::new(Self {
            stdin: Mutex::new(Some(stdin)),
            child: Mutex::new(Some(child)),
            shared,
            reader: Mutex::new(Some(reader)),
        });

        if let Err(err) = session.shared.wait_ready(config.ready_timeout) {
            session.terminate(err.clone());
            return Err(err);
        }

        Ok(session)
    }

    fn terminate(&self, reason: SidecarError) {
        self.shared.fail_all(reason);
        // Dropping stdin signals EOF so sidecar.ts can close its SQLite store cleanly.
        {
            let mut stdin = self.stdin.lock().unwrap_or_else(|e| e.into_inner());
            stdin.take();
        }
        if let Some(mut child) = self.child.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let deadline = Instant::now() + SHUTDOWN_GRACE_TIMEOUT;
            let exited = loop {
                match child.try_wait() {
                    Ok(Some(_)) => break true,
                    Ok(None) if Instant::now() < deadline => {
                        thread::sleep(Duration::from_millis(15));
                    }
                    _ => break false,
                }
            };
            if !exited {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        if let Some(handle) = self.reader.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = handle.join();
        }
    }

    fn send_bytes(&self, bytes: &[u8]) -> Result<(), SidecarError> {
        let mut stdin_guard = self.stdin.lock().unwrap_or_else(|e| e.into_inner());
        let Some(stdin) = stdin_guard.as_mut() else {
            return Err(self.shared.failure().unwrap_or(SidecarError::ProcessExited));
        };
        stdin
            .write_all(bytes)
            .and_then(|()| stdin.flush())
            .map_err(|e| SidecarError::Io(e.to_string()))
    }
}

fn read_loop<R: std::io::Read>(stdout: R, shared: Arc<SessionShared>) {
    let mut reader = BufReader::new(stdout);
    loop {
        match read_frame(&mut reader, MAX_FRAME_BYTES) {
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
                            state.pending.remove(&request_id)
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
                            state.pending.remove(&request_id)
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
        format!("req-{seq}")
    }

    /// Starts a `run.start` execution while tracking the active `requestId` so concurrent
    /// `cancel_run` calls can target it and overlapping starts are rejected with `BUSY`.
    /// Returns `(request_id, response_data)`.
    pub fn start_run(
        &self,
        request_id: Option<String>,
        mode: &str,
        goal: &str,
        workflow: Value,
    ) -> Result<(String, Value), SidecarError> {
        if self.shutting_down.load(Ordering::SeqCst) {
            return Err(SidecarError::Shutdown);
        }
        if !matches!(mode, "demo" | "live") {
            return Err(SidecarError::InvalidRequest(format!(
                "지원하지 않는 mode: {mode}"
            )));
        }
        if goal.trim().is_empty() {
            return Err(SidecarError::InvalidRequest(
                "goal은 비어 있을 수 없습니다.".into(),
            ));
        }
        let req_id = match request_id {
            Some(id) if is_valid_request_id(&id) => id,
            Some(id) => {
                return Err(SidecarError::InvalidRequest(format!(
                    "유효하지 않은 requestId: {id}"
                )));
            }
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
        let _guard = ActiveRunGuard {
            slot: &self.active_request_id,
            request_id: req_id.clone(),
        };
        let params = json!({
            "mode": mode,
            "goal": goal,
            "workflow": workflow,
        });
        let data = self.request_with_id(&req_id, "run.start", params)?;
        Ok((req_id, data))
    }

    /// Sends `run.cancel` for the specified `target_request_id` (or the currently active run
    /// when `None`). Rejects immediately with `NOT_RUNNING` when no matching run is active
    /// so idle cancel calls never spawn a new sidecar process.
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
                .ok_or(SidecarError::NotRunning)?,
        };
        if self.active_request_id().as_deref() != Some(target.as_str()) {
            return Err(SidecarError::NotRunning);
        }
        self.request("run.cancel", json!({ "targetRequestId": target }))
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
            old.terminate(SidecarError::ProcessExited);
        }

        let config = self.resolved_config()?;
        let event_sink = self
            .event_sink
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let spawned = Session::spawn(&config, event_sink)?;
        self.spawn_count.fetch_add(1, Ordering::SeqCst);

        let mut guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        if self.shutting_down.load(Ordering::SeqCst) {
            drop(guard);
            spawned.terminate(SidecarError::Shutdown);
            return Err(SidecarError::Shutdown);
        }
        *guard = Some(Arc::clone(&spawned));
        Ok(spawned)
    }

    fn invalidate_if_same(&self, session: &Arc<Session>, reason: SidecarError) {
        let mut guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(current) = guard.as_ref()
            && Arc::ptr_eq(current, session)
        {
            let old = guard.take().expect("checked Some");
            drop(guard);
            old.terminate(reason);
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
        if !PROTOCOL_METHODS.contains(&method) {
            return Err(SidecarError::InvalidRequest(format!(
                "지원하지 않는 메서드: {method}"
            )));
        }
        let envelope = json!({
            "protocolVersion": PROTOCOL_VERSION,
            "requestId": request_id,
            "method": method,
            "params": params,
        });
        let frame = encode_frame(&envelope, MAX_FRAME_BYTES)?;
        let timeout = self.request_timeout();

        // Retry registration at most once if a previous session died right before registering.
        let mut attempt = 0;
        let (session, rx) = loop {
            attempt += 1;
            let session = self.ensure_session()?;
            let (tx, rx) = mpsc::channel();
            let register_error = {
                let mut state = session.shared.state.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(err) = state.failed.clone() {
                    Some(err)
                } else {
                    state.pending.insert(request_id.to_owned(), tx);
                    None
                }
            };
            match register_error {
                None => break (session, rx),
                Some(err) if attempt == 1 && !self.shutting_down.load(Ordering::SeqCst) => {
                    self.invalidate_if_same(&session, err);
                }
                Some(err) => return Err(err),
            }
        };

        if let Err(err) = session.send_bytes(&frame) {
            session
                .shared
                .state
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .pending
                .remove(request_id);
            let effective = session.shared.failure().unwrap_or(err);
            self.invalidate_if_same(&session, effective.clone());
            return Err(effective);
        }

        match rx.recv_timeout(timeout) {
            Ok(result) => result,
            Err(RecvTimeoutError::Disconnected) => Err(session
                .shared
                .failure()
                .unwrap_or(SidecarError::ProcessExited)),
            Err(RecvTimeoutError::Timeout) => {
                session
                    .shared
                    .state
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .pending
                    .remove(request_id);
                Err(SidecarError::Timeout)
            }
        }
    }

    pub fn shutdown(&self) {
        self.shutting_down.store(true, Ordering::SeqCst);
        let _life = self.lifecycle.lock().unwrap_or_else(|e| e.into_inner());
        let session = {
            let mut guard = self.session.lock().unwrap_or_else(|e| e.into_inner());
            guard.take()
        };
        if let Some(session) = session {
            session.terminate(SidecarError::Shutdown);
        }
        let mut active = self
            .active_request_id
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *active = None;
    }
}

impl Drop for SidecarManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[cfg(test)]
#[path = "sidecar_tests.rs"]
mod tests;
