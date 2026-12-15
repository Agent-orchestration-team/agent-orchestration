import { invoke } from "@tauri-apps/api/core";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../src/app/App";
import { validateRun } from "../src/features/workflow-chat/executionReply";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const id = "11111111-aaaa-4aaa-8aaa-111111111111";
const second = "22222222-aaaa-4aaa-8aaa-222222222222";
const runId = "33333333-aaaa-4aaa-8aaa-333333333333";
const folder = "/tasks/" + id + "/runs/" + runId + "/";
const plan = { status: "draft", mode: "demo", taskId: id, markdown: "# 계획 A", inputs: [] };
const file = (name: string) => ({ name, path: folder + name });
const completed = { status: "completed", mode: "demo", taskId: id, runId, markdown: "## 답변\n\n- 결과",
  draft: null, review: null, error: null, issues: [], artifacts: [file("answer.md")], recordPath: folder + "execution.json" };
const request = () => screen.getByRole<HTMLTextAreaElement>("textbox", {name:"업무 요청"});
const button = (name: string) => screen.getByRole("button",{name});
const click = (name: string) => fireEvent.click(button(name));
async function generate(reply: unknown, heading: string) {
  ipc.mockResolvedValueOnce(reply);
  fireEvent.change(request(),{target:{value:"계획을 만들어줘"}});
  click("전송");
  await screen.findByRole("heading",{name:heading});
}
beforeEach(()=>ipc.mockReset());

it("isolates materials and confirmations, locks Home synchronously, preserves mode and results across navigation", async()=>{
  render(<App/>);
  const inputs = [{name:"source", description:"원문", required:true, type:"text"},
    {name:"note", description:"비고", required:false, type:"text"}];
  await generate({...plan,inputs},"계획 A");
  const field = screen.getByLabelText("원문 (필수)");
  fireEvent.change(field,{target:{value:"  \n"}});
  expect(button("Workflow 실행")).toBeDisabled();
  fireEvent.change(field,{target:{value:"  자료\n끝  "}});
  click("Workflow 실행"); expect(ipc).toHaveBeenCalledTimes(1);
  click("취소"); expect(field).toHaveValue("  자료\n끝  ");
  fireEvent.change(screen.getByRole("combobox",{name:"요청 모드"}),{target:{value:"live"}});
  await generate({...plan,taskId:second,mode:"live",inputs,markdown:"# 계획 B"},"계획 B");
  const [a,b] = screen.getAllByRole("heading",{name:/계획 [AB]/}).map(h=>within(h.closest("li")!));
  expect(b.getByLabelText("원문 (필수)")).toHaveValue("");
  fireEvent.change(b.getByLabelText("원문 (필수)"),{target:{value:"B"}});
  fireEvent.click(b.getByRole("button",{name:"Workflow 실행"}));expect(b.getByText(/실제 API 사용량/)).toBeVisible();
  fireEvent.click(b.getByRole("button",{name:"취소"}));
  fireEvent.click(a.getByRole("button",{name:"Workflow 실행"}));expect(a.getByText(/Demo · 고정 예시를 실행/)).toBeVisible();
  let finish!: (reply:unknown)=>void;
  ipc.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
  const approve = a.getByRole("button",{name:"실행 승인"});
  act(()=>{fireEvent.click(approve);fireEvent.click(approve);fireEvent.submit(request().form!);});
  expect(ipc).toHaveBeenCalledTimes(3);
  expect(ipc).toHaveBeenLastCalledWith("agent_task",{payload:{action:"run",taskId:id,inputs:{source:"  자료\n끝  "}}});
  expect(b.getByRole("button",{name:"Workflow 실행"})).toBeDisabled();
  expect(a.getByText(/실행하고 있습니다/)).toBeVisible();
  const nav=within(screen.getByRole("navigation",{name:"주 탐색"}));
  fireEvent.click(nav.getByRole("button",{name:"설정"}));
  await act(async()=>finish(completed));
  fireEvent.click(nav.getByRole("button",{name:"홈"}));
  expect(a.getByRole("heading",{name:"답변"})).toBeVisible();
  expect(a.getByText("계획 A")).toBeVisible();
  fireEvent.click(a.getByText("Runtime 저장 정보"));
  expect(a.getByText("answer.md")).toBeVisible();
  expect(a.queryByRole("button",{name:"Workflow 실행"})).toBeNull();
  expect(b.getByRole("button",{name:"Workflow 실행"})).toBeEnabled();
});

it("blocks non-text material before confirmation",async()=>{
  render(<App/>);
  await generate({...plan,inputs:[{name:"source",description:"파일",required:true,type:"file_ref"}]},"계획 A");
  expect(button("Workflow 실행")).toBeDisabled();expect(screen.getByText(/지원하지 않는 입력 형식/)).toBeVisible();
  expect(ipc).toHaveBeenCalledTimes(1);
});
it("preserves the plan and disables rerun after IPC failure",async()=>{
  render(<App/>);await generate(plan,"계획 A");
  ipc.mockRejectedValueOnce("이미 AI 작업이 실행 중입니다.");
  click("Workflow 실행");click("실행 승인");
  await screen.findByText("이미 AI 작업이 실행 중입니다.");
  expect(screen.getByRole("heading",{name:"계획 A"})).toBeVisible();
  expect(screen.queryByRole("button",{name:"Workflow 실행"})).toBeNull();
});
it("keeps review drafts and review Markdown distinct from approved output",async()=>{
  render(<App/>);await generate(plan,"계획 A");
  ipc.mockResolvedValueOnce({...completed,status:"needs_review",markdown:"",draft:"# 미확정",review:"## 수정 의견",
    artifacts:[file("draft.md"),file("review.md")]});
  click("Workflow 실행");click("실행 승인");await screen.findByRole("heading",{name:"수정 의견"});
  expect(screen.getByRole("heading",{name:"미확정"})).toBeVisible();
  expect(screen.queryByText("Workflow 실행 완료")).toBeNull();
});
it.each([null,{...completed,status:"new"},{...completed,taskId:second},{...completed,mode:"live"},
  {...completed,markdown:" "},{...completed,runId:undefined},{...completed,recordPath:"wrong"},
  {...completed,artifacts:[]},{...completed,artifacts:[file("other.md")]},{...completed,issues:"bad"},
  {...completed,status:"needs_review",markdown:"",review:null,draft:null,artifacts:[]},
])("rejects uncorrelated or malformed execution envelope %#",reply=>{
  expect(validateRun(reply,id,"demo")).toMatchObject({kind:"failed",message:expect.stringContaining("형식")});
});
it("recognizes actual blocked readiness and sanitizes CLI/provider failures",()=>{
  const failed={...completed,status:"failed",error:"MISSING_INPUT",markdown:"",artifacts:[],
    issues:[{code:"MISSING_INPUT",node_id:"input",detail:"private value"}]};
  expect(validateRun(failed,id,"demo")).toMatchObject({kind:"blocked"});
  const error=validateRun({...failed,error:"API_HTTP_401",issues:[],message:"private value"},id,"demo");
  expect(error.message).toContain("401");expect(JSON.stringify(error)).not.toContain("private value");
  expect(validateRun({status:"failed",error:"RUNTIME_TIMEOUT"},id,"demo").message).toContain("제한 시간");
});
it("reports only the execution record from legacy replies without artifact metadata",()=>{
  const {artifacts, ...legacy}=completed;
  expect(artifacts).toHaveLength(1);
  expect(validateRun(legacy,id,"demo")).toMatchObject({kind:"completed",recordPath:legacy.recordPath,artifacts:[]});
});
