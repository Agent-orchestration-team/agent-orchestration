import { useId, useState, type ReactNode } from "react";
import { useWorkspace } from "../app/store";
import { useShallow } from "zustand/react/shallow";
import { ListHead } from "../components/RecordList";
import { modes } from "../components/ModePicker";
import { inputValidationMessage } from "../domain/userInput";
import { createUserInputRequest } from "../domain/userInputRequest";
import { validateCoreResponse } from "../domain/coreResponse";
import { useTransmission } from "../domain/useTransmission";
import { isDesktop } from "../platform/desktop";

const reasons: Record<string, string> = {
  RESPONSE_INVALID: "응답 형식이 계약과 다릅니다.",
  RESPONSE_MISMATCH: "응답의 요청 ID가 보낸 요청과 다릅니다.",
  RESPONSE_TEXT_MISMATCH: "Core가 받은 원문이 보낸 원문과 다릅니다.",
};

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="settings-group" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      <div>{children}</div>
    </section>
  );
}

function Row({ title, value, children }: { title: string; value?: ReactNode; children: ReactNode }) {
  return (
    <div className="settings-row">
      <div>
        <h3>{title}</h3>
        <p>{children}</p>
      </div>
      {value}
    </div>
  );
}

/** Round-trips a message through the Rust reception command to confirm the desktop bridge. */
export function ConnectionCheck() {
  const [text, setText] = useState("연결 확인 메시지");
  const { state, send } = useTransmission();
  const problem = inputValidationMessage(text);
  const problemId = useId();
  const shownProblem = problem && text ? problem : "";
  let result: { tone: "ok" | "error"; message: string } | undefined;
  if (state.status === "received" || state.status === "rejected") {
    const checked = validateCoreResponse(state.request, state.response);
    result =
      checked.status === "received"
        ? { tone: "ok", message: `Rust Core가 요청을 받았습니다 · ${checked.receivedText.length.toLocaleString()}자 원문 일치` }
        : checked.status === "rejected"
          ? { tone: "error", message: `Core가 입력을 거부했습니다 · ${checked.message} (${checked.errorCode})` }
          : { tone: "error", message: reasons[checked.code] ?? checked.code };
  } else if (state.status === "error") result = { tone: "error", message: "데스크톱 앱과 통신하지 못했습니다. (IPC_ERROR)" };
  else if (state.status === "unconfirmed") result = { tone: "error", message: "10초 안에 응답을 확인하지 못했습니다. (RESPONSE_UNCONFIRMED)" };
  return (
    <Group title="연결 확인">
      <Row title="Rust Core 수신 확인">
        입력을 UUID와 함께 Rust로 보내고, 응답의 ID와 원문이 일치하는지 확인합니다. AI를 호출하지 않습니다.
        {!isDesktop() && " 브라우저 미리보기에서는 모의 응답을 사용합니다."}
      </Row>
      <form
        className="connection-form"
        onSubmit={event => {
          event.preventDefault();
          const request = createUserInputRequest(text);
          if (request) void send(request);
        }}
      >
        <input
          aria-label="수신 확인 메시지"
          aria-invalid={shownProblem ? true : undefined}
          aria-describedby={shownProblem ? problemId : undefined}
          value={text}
          onChange={event => setText(event.target.value)}
        />
        <button className="button secondary" disabled={!!problem || state.status === "sending"}>
          {state.status === "sending" ? "확인 중…" : "수신 확인"}
        </button>
      </form>
      {shownProblem && (
        <p id={problemId} className="field-problem" role="alert">
          {shownProblem}
        </p>
      )}
      {result && (
        <p className={`connection-result ${result.tone}`} role="status">
          {result.message}
        </p>
      )}
    </Group>
  );
}

export function SettingsPage() {
  const s = useWorkspace(useShallow(state => ({ job: state.job, mode: state.mode, setMode: state.setMode })));
  return (
    <div className="list-page">
      <ListHead title="Settings" />
      <div className="settings">
        <div>
          <Group title="실행">
            <Row
              title="기본 실행 모드"
              value={
                <div className="segmented" role="group" aria-label="기본 실행 모드">
                  {modes.map(mode => (
                    <button key={mode.id} aria-pressed={s.mode === mode.id} disabled={!!s.job} onClick={() => s.setMode(mode.id)}>
                      {mode.short}
                    </button>
                  ))}
                </div>
              }
            >
              {modes.find(mode => mode.id === s.mode)?.detail} 계획은 생성할 때의 모드로 저장되고 실행할 때도 같은 모드를 사용합니다.
            </Row>
            <Row title="실제 AI 연결" value={<span>.env</span>}>
              Live 모드는 <code>packages/agent-runtime/.env</code>의 설정을 사용합니다. FactChat Gateway(OpenAI·Gemini·Claude) 또는 OpenAI 직접 연결을 지원합니다. API 키는 앱
              화면에 저장하지 않습니다.
            </Row>
            <Row title="동시 실행" value={<span>1개</span>}>
              Runtime은 한 번에 AI 요청 하나를 처리합니다. 요청마다 Node 프로세스를 시작하며 최대 약 5분 뒤 시간 초과로 종료합니다.
            </Row>
          </Group>
          <ConnectionCheck />
          <Group title="저장과 지원 범위">
            <Row title="로컬 기록" value={<span>{isDesktop() ? "이 컴퓨터" : "이 탭"}</span>}>
              {isDesktop()
                ? "계획은 이 컴퓨터의 앱 데이터 폴더(macOS: ~/Library/Application Support/com.capstone.agentworkspace.integrated/desktop-tasks)의 <계획 ID>/에, 실행은 그 아래 runs/<실행 ID>/에 JSON과 Markdown으로 저장됩니다. 앱을 닫아도 남습니다."
                : "브라우저 미리보기는 Runtime 없이 화면을 확인하기 위한 모드입니다. 기록은 이 탭의 세션 저장소에만 보관됩니다."}
            </Row>
            <Row title="현재 지원하지 않는 작업" value={<span>텍스트 작업</span>}>
              웹 검색·외부 도구 실행·PDF 출력, 실행 중 취소, 여러 Workflow 병렬 실행, 실시간 단계 진행 표시는 후속 범위입니다.
            </Row>
          </Group>
        </div>
      </div>
    </div>
  );
}
