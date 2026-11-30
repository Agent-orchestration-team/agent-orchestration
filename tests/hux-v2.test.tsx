import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, it, vi } from "vitest";
import { WorkflowExecution, type ExecutionForm } from "../src/features/workflow-chat/WorkflowExecution";
import App from "../src/app/App";
import MainPage from "../src/pages/MainPage";
import StoredWorkspace from "../src/pages/StoredWorkspace";
import { SessionContext } from "../src/app/workSession";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const input = () => screen.getByRole<HTMLTextAreaElement>("textbox", {name:"업무 요청"});
const edit = (value: string) => fireEvent.change(input(), {target:{value}});
const click = (name: string) => fireEvent.click(screen.getByRole("button", {name}));
const enter = () => fireEvent.keyDown(input(), {key:"Enter"});
function pending() {
  let resolve!: (reply: unknown) => void;
  ipc.mockReturnValueOnce(new Promise(done => {resolve = done;}));
  return async (reply: unknown) => act(async () => resolve(reply));
}
beforeEach(() => ipc.mockReset());

it.each(["untouched", "edited", "deleted", "composing"])("TC-INPUT-001/002 · late invalid plan with %s draft", async state => {
  render(<MainPage/>);
  const finish = pending();
  edit("  기존 업무\n한글  ");
  enter();
  expect(input()).toHaveValue("");
  expect(document.querySelector(".chat-user p")?.textContent).toBe("  기존 업무\n한글  ");
  if (state === "edited" || state === "deleted") edit("새 요청");
  if (state === "deleted") edit("");
  if (state === "composing") fireEvent.compositionStart(input());
  await finish(null);
  expect(input()).toHaveValue(state === "untouched" ? "  기존 업무\n한글  " : state === "edited" ? "새 요청" : "");
  expect(screen.getByRole("button", {name:"원문 불러오기"})).toBeEnabled();
  if (state === "edited") {
    click("원문 불러오기"); click("취소"); expect(input()).toHaveValue("새 요청");
    click("원문 불러오기"); click("교체"); expect(input()).toHaveValue("  기존 업무\n한글  ");
    expect(screen.queryByRole("button", {name:/보관한 초안/})).not.toBeInTheDocument();
  }
});

it("TC-INPUT-003 · composition, confirmation Enter, repeat and modifiers do not submit", () => {
  render(<MainPage/>);
  edit("한글 요청");
  fireEvent.compositionStart(input()); enter(); fireEvent.compositionEnd(input()); enter();
  fireEvent.keyUp(input(), {key:"Enter"});
  for (const options of [{shiftKey:true},{repeat:true},{keyCode:229},{isComposing:true}])
    fireEvent.keyDown(input(), {key:"Enter", ...options});
  expect(ipc).not.toHaveBeenCalled();
  pending(); enter(); enter();
  expect(ipc).toHaveBeenCalledTimes(1);
  expect(input()).toHaveValue("");
});

it("TC-NAV-003 · keeps the input on cancel and discards it on a confirmed fresh start", async () => {
  render(<App/>);
  edit("새 업무 전 초안"); click("새 업무 시작");
  fireEvent.click(await screen.findByRole("button", {name:"계속 작성"}));
  expect(input()).toHaveValue("새 업무 전 초안");
  click("새 업무 시작");
  fireEvent.click(await screen.findByRole("button", {name:"지우고 시작"}));
  expect(input()).toHaveValue("");
  expect(input()).toHaveFocus();
  expect(screen.queryByRole("button", {name:/보관한 초안/})).not.toBeInTheDocument();
});

it("TC-EXEC-005 · hidden completion retains one notification and leaves another panel's input alone", async () => {
  render(<App/>);
  const finish = pending();
  edit("계획 요청"); enter(); click("AI 계획·실행");
  const direct = screen.getByLabelText("요청");
  fireEvent.change(direct,{target:{value:"다른 탭 초안"}}); direct.focus();
  await finish(null);
  expect(direct).toHaveFocus(); expect(direct).toHaveValue("다른 탭 초안");
  const menu = screen.getByText("작업 알림 · 1").closest("details")!;
  menu.open = true; fireEvent(menu,new Event("toggle"));
  const list = await screen.findByRole("region",{name:"현재 작업 및 알림"});
  fireEvent.click(within(list).getByRole("button",{name:/업무 채팅/}));
  expect(input()).toBeVisible(); expect(screen.getByText("Workflow 생성 실패")).toBeVisible();
});

it("TC-DATA-003/004 · filters 1000 stored rows locally, keeping failed and other counts scoped to the read", async () => {
  const taskId="11111111-aaaa-4aaa-8aaa-111111111111";
  const rows = Array.from({length:1000}, (_,i) => ({kind:"run",taskId,
    runId:"22222222-aaaa-4aaa-8aaa-"+String(i).padStart(12,"0"),title:"기록 "+i,
    mode:"demo",time:"2026-11-30",status:i===3 ? "failed" : "running",hasWorkflow:true,files:[]}));
  ipc.mockResolvedValueOnce({items:rows,warnings:[]});
  render(<SessionContext.Provider value={new Map()}><StoredWorkspace query={{action:"list_runs"}} revision={0} navigate={vi.fn()}/></SessionContext.Provider>);
  const search = await screen.findByLabelText("실행 검색");
  fireEvent.change(search,{target:{value:rows[3].runId}});
  expect(screen.getByText("조회 1000건 · 검색 결과 1건")).toBeVisible();
  expect(screen.getByRole("row",{name:/기록 3/})).toHaveTextContent("실패");
  expect(ipc).toHaveBeenCalledTimes(1);
});

it("TC-EXEC-002 · a changed confirmation snapshot requires a fresh review", () => {
  const approve = vi.fn(), change = vi.fn();
  const plan = {kind:"generated" as const, taskId:"task-a", markdown:"plan", inputs:[{name:"source",description:"자료",type:"text",required:true}], blockers:[]};
  const form: ExecutionForm = {inputs:{source:"one"},confirming:false};
  const view = render(<WorkflowExecution plan={plan} mode="demo" form={form} busy={false} onApprove={approve} onChange={change}/>);
  click("Workflow 실행");
  view.rerender(<WorkflowExecution plan={plan} mode="demo" form={{...form,confirming:true}} busy={false} onApprove={approve} onChange={change}/>);
  expect(screen.getByRole("dialog")).toBeVisible();
  view.rerender(<WorkflowExecution plan={plan} mode="live" form={{inputs:{source:"two"},confirming:true}} busy={false} onApprove={approve} onChange={change}/>);
  expect(change).toHaveBeenLastCalledWith({inputs:{source:"two"},confirming:false});
  expect(screen.getByRole("button",{name:"실행 승인"})).toBeDisabled();
  expect(approve).not.toHaveBeenCalled();
});

it("TC-A11Y-001 · plain textarea shortcut shares rail state and excludes repeat, IME and rich editors", () => {
  render(<App/>); input().focus();
  const key = {key:"b",ctrlKey:true};
  fireEvent.keyDown(input(),key);
  const toggle = screen.getByRole("button",{name:"사이드바 펼치기"});
  expect(toggle).toHaveAttribute("aria-expanded","false"); expect(input()).toHaveFocus();
  fireEvent.keyDown(input(),{...key,repeat:true}); fireEvent.keyDown(input(),{...key,isComposing:true});
  const rich = document.createElement("div"); rich.setAttribute("contenteditable","true"); document.body.append(rich);
  fireEvent.keyDown(rich,key); rich.remove();
  expect(toggle).toHaveAttribute("aria-expanded","false");
  fireEvent.keyDown(input(),key); expect(toggle).toHaveAttribute("aria-expanded","true");
});

it("TC-REVIEW-001 · draft lives across navigation but leaves the approval unavailable", () => {
  render(<App/>); click("사용자 검토");
  const target=screen.getByLabelText("비교 대상");
  fireEvent.change(target,{target:{value:"검토 중인 예시"}});
  fireEvent.change(screen.getByLabelText("조사 시장"),{target:{value:"국내 시장"}});
  click("실행 상세로 돌아가기"); click("사용자 검토");
  expect(screen.getByLabelText("비교 대상")).toHaveValue("검토 중인 예시");
  expect(screen.getByLabelText("조사 시장")).toHaveValue("국내 시장");
  expect(screen.getByRole("button",{name:"승인 · 준비 중"})).toBeDisabled();
});

it("TC-DATA-002 · distinct attempts, no verdict, step evidence and overall result retain their scope", async () => {
  const taskId="11111111-aaaa-4aaa-8aaa-111111111111",runId="22222222-aaaa-4aaa-8aaa-222222222222";
  ipc.mockResolvedValueOnce({warnings:[],items:[{kind:"run",taskId,runId,title:"테스트",time:"now",mode:"demo",
    status:"failed",hasWorkflow:false,files:[],graph:null,steps:[
      {node_id:"review",attempt:1,issues:["수정 요청"],verdict:"needs_revision",outputs:{out:"첫 단계 출력"}},
      {node_id:"review",attempt:2,issues:[],verdict:null,outputs:{out:"다음 단계 출력"}}
    ],error:"시험 오류",output:{answer:"전체 출력"}}]});
  render(<StoredWorkspace revision={0} navigate={vi.fn()} query={{action:"get_run",taskId,runId}}/>);
  expect(await screen.findByText("첫 단계 출력")).toBeVisible();
  expect(screen.getByText("수정 요청")).toBeVisible(); click("review · 시도 2");
  expect(screen.getByText("단계별 AI 검토 판정 미제공")).toBeVisible();
  expect(screen.getByText("다음 단계 출력")).toBeVisible(); expect(screen.getByText("전체 출력")).toBeVisible();
  expect(screen.getByRole("button",{name:"관련 계획"})).toBeDisabled();
});

it("TC-EDGE-007 · two runs with the same artifact filename cannot exchange bodies", async () => {
  const taskId="11111111-aaaa-4aaa-8aaa-111111111111", a="22222222-aaaa-4aaa-8aaa-222222222222", b="33333333-aaaa-4aaa-8aaa-333333333333";
  const file=(runId:string, markdown:string) => ({warnings:[],items:[{kind:"artifact",name:"answer.md",taskId,runId,markdown,title:"같은 업무",status:"completed",mode:"demo",time:"now"}]});
  ipc.mockResolvedValueOnce(file(a,"첫 실행 결과")).mockResolvedValueOnce(file(a,"잘못 연결된 결과")).mockResolvedValueOnce(file(b,"둘째 실행 결과"));
  const props={revision:0,navigate:vi.fn()};
  const query={action:"get_artifact" as const,name:"answer.md" as const,taskId,runId:a};
  const view=render(<StoredWorkspace {...props} query={query}/>);
  expect(await screen.findByText("첫 실행 결과")).toBeVisible();
  view.rerender(<StoredWorkspace {...props} query={{...query,runId:b}}/>);
  expect(await screen.findByRole("alert")).toHaveTextContent("INVALID_RESPONSE");
  expect(screen.queryByText("첫 실행 결과")).toBeNull(); expect(screen.queryByText("잘못 연결된 결과")).toBeNull();
  click("다시 조회"); expect(await screen.findByText("둘째 실행 결과")).toBeVisible();
});
