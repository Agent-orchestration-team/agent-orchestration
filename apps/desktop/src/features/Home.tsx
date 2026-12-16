import { useEffect, useState } from "react";
import { Compass, ScrollText, Scale, ArrowUpRight, Workflow as WorkflowIcon, LoaderCircle } from "lucide-react";
import { useWorkspace } from "../app/store";
import { useShallow } from "zustand/react/shallow";
import { TaskComposer } from "../components/TaskComposer";
import MarkdownContent from "../components/markdown/MarkdownContent";
import { isDesktop } from "../platform/desktop";

export const samples = [
  {
    icon: Compass,
    title: "개념 설명",
    description: "AI 에이전트와 워크플로우의 차이를 예시와 함께 정리합니다.",
    request: "AI 에이전트와 워크플로우의 차이를 예시와 함께 설명해줘. 웹 검색 없이 답변해줘.",
  },
  {
    icon: ScrollText,
    title: "회의록 정리",
    description: "붙여 넣은 회의 기록에서 결정 사항과 다음 할 일을 뽑습니다.",
    request: "첨부한 회의록에서 결정 사항, 담당자별 할 일, 미해결 질문을 정리한 요약 문서를 만들어줘.",
  },
  {
    icon: Scale,
    title: "기획안 비교",
    description: "세 기획안을 같은 기준으로 비교하고 추천 근거를 씁니다.",
    request:
      "첨부한 기획안 A·B·C를 개발 난이도, 사용자 가치, 차별성으로 비교하고 캡스톤 주제를 추천하는 보고서를 써줘. 외부 검색 없이 첨부 자료만 사용해.",
  },
];

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.round((now - since) / 1000));
  return <>{seconds < 60 ? `${seconds}초` : `${Math.floor(seconds / 60)}분 ${seconds % 60}초`}</>;
}

export function Home() {
  const s = useWorkspace(useShallow(state => ({ job: state.job, mode: state.mode, notice: state.notice, setDraft: state.setDraft })));
  const planning = s.job?.kind === "plan";
  return (
    <div className="home-page">
      <div className="home-scroll">
        <div className="home-content">
          <div className="home-hero">
            <div className="brand-mark">
              <WorkflowIcon size={25} strokeWidth={1.6} />
            </div>
            <p className="home-kicker">아이디어를 실행 가능한 흐름으로</p>
            <h1>어떤 일을 함께 해볼까요?</h1>
            <p>할 일을 알려 주세요. 실행 전에 계획과 단계를 확인하고, 승인한 뒤에 실행합니다.</p>
          </div>
          <TaskComposer />
          {planning && s.job && (
            <div className="notice progress-notice" role="status">
              <LoaderCircle size={15} className="spin" aria-hidden="true" />
              <span>
                {s.mode === "live" ? "실제 AI로" : "고정 예시로"} 계획을 만들고 있습니다 · <Elapsed since={s.job.startedAt} />
                <small>Live 모드는 최대 약 5분이 걸릴 수 있습니다. 다른 화면으로 이동해도 계속 진행됩니다.</small>
              </span>
            </div>
          )}
          {s.notice?.kind === "failed" && (
            <div className="notice error-notice" role="alert">
              <strong>계획을 만들지 못했습니다.</strong>
              <p>{s.notice.message}</p>
              {!isDesktop() && <p>브라우저 미리보기에는 Runtime이 없어 Live 모드를 사용할 수 없습니다. 데스크톱 앱에서 실행하세요.</p>}
            </div>
          )}
          {s.notice?.kind === "needs_clarification" && (
            <section className="card clarification" aria-labelledby="clarification-title">
              <div className="eyebrow">NEEDS CLARIFICATION</div>
              <h2 id="clarification-title">계획 전에 확인할 내용이 있습니다</h2>
              <p className="subtle">질문에 대한 답을 원래 요청에 덧붙여 다시 시작하세요. 요청 원문은 입력창에 남아 있습니다.</p>
              <details>
                <summary>Runtime 질문 전문</summary>
                <MarkdownContent content={s.notice.markdown} />
              </details>
            </section>
          )}
          <section className="home-recommended">
            <div className="section-heading">
              <h2>이런 업무로 시작해 보세요</h2>
              <span>SAMPLE REQUESTS</span>
            </div>
            <div className="recommend-grid">
              {samples.map((sample, i) => {
                const Icon = sample.icon;
                return (
                  <button
                    className="recommend-card"
                    key={sample.title}
                    disabled={planning}
                    onClick={() => {
                      s.setDraft(sample.request);
                      requestAnimationFrame(() => document.getElementById("home-task")?.focus());
                    }}
                  >
                    <div className={`recommend-icon tint-${i}`}>
                      <Icon size={20} />
                    </div>
                    <ArrowUpRight size={14} className="card-arrow" />
                    <h3>{sample.title}</h3>
                    <p>{sample.description}</p>
                    <span className="card-label">요청 예시 · 입력창에 채우기</span>
                  </button>
                );
              })}
            </div>
          </section>
          <p className="concept-note">
            {s.mode === "live" ? "LIVE MODE" : "DEMO MODE"} <span>·</span>{" "}
            {s.mode === "live"
              ? "계획 생성과 실행이 각각 실제 AI를 호출합니다."
              : "계획과 답변은 Runtime의 고정 예시이며, 입력에 맞춘 실제 AI 응답이 아닙니다."}
          </p>
        </div>
      </div>
      <footer className="home-bottom">
        <span>LOCAL WORKSPACE</span>
        <span>{isDesktop() ? "계획·실행 기록은 이 컴퓨터의 Runtime 폴더에 저장됩니다" : "브라우저 미리보기 · 기록은 이 탭에만 보관됩니다"}</span>
      </footer>
    </div>
  );
}
