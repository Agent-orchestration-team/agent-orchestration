import { invoke } from "@tauri-apps/api/core";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../src/app/App";
import { validatePlan } from "../src/features/workflow-chat/workflowReply";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const taskId = "f1111111-aaaa-4bbb-8ccc-eeeeeeeeeeee";
const draft = { taskId, mode: "demo", status: "draft", inputs: [], markdown: "# 계획\n\n1. 조사" };
const input = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "업무 요청" });
const modes = () => screen.getByRole("combobox", { name: "요청 모드" });
const send = () => screen.getByRole("button", { name: "전송" });
function edit(value: string) { fireEvent.change(input(), { target: { value } }); }
function mode(value: string) { fireEvent.change(modes(), { target: { value } }); }
function nav(name: string) {
  fireEvent.click(within(screen.getByRole("navigation", { name: "주 탐색" })).getByRole("button", { name }));
}
beforeEach(() => { ipc.mockReset(); });

it("WC-T01/03/04/06/08/10/18 pending turn survives navigation, duplicate form events and one plan call", async () => {
  let finish!: (value: unknown) => void;
  ipc.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const { container } = render(<App />);
  expect(modes()).toHaveValue("demo");
  const raw = "  ### 요청\nLatin 😀  ";
  edit(raw);
  const form = input().form!;
  act(() => { fireEvent.submit(form); fireEvent.submit(form); });
  expect(send()).toBeDisabled();
  fireEvent.keyDown(input(), {key:"Enter"});
  fireEvent.click(send());
  expect(ipc.mock.calls).toEqual([["agent_task", {payload:{action:"plan", request:raw, mode:"demo"}}]]);
  const turn = container.querySelector(".chat-turn")!;
  expect(turn.querySelector(".chat-user p")?.textContent).toBe(raw);
  expect(turn).toHaveTextContent("생성하고 있습니다");
  const id = turn.getAttribute("data-request-id");
  expect(id).toBeTruthy();
  nav("설정");
  await act(async () => finish(draft));
  nav("홈");
  expect(container.querySelector(".chat-turn")).toBe(turn);
  expect(turn).toHaveAttribute("data-request-id", id);
  expect(turn).toHaveTextContent(taskId);
  expect(turn).not.toHaveTextContent("생성하고 있습니다");
  expect(screen.getByRole("heading", {name:"계획"})).toBeVisible();
  expect(turn.querySelector(".markdown-content ol li")).toHaveTextContent("조사");
  expect(ipc).toHaveBeenCalledTimes(1);
});

it("WC-T02 blocks invalid and over-limit submissions, permits the UTF-8 boundary", () => {
  render(<App />);
  for (const text of ["", " \n\t ", "😀!!!", "한".repeat(2731)]) {
    edit(text); fireEvent.submit(input().form!);
    expect(send()).toBeDisabled();
  }
  expect(ipc).not.toHaveBeenCalled();
  edit("한".repeat(2730) + "ab");
  expect(send()).toBeEnabled();
});

it("WC-T05/07/09/11/16/17 retains each mode and safely renders clarification Markdown", async () => {
  const {container} = render(<App />);
  ipc.mockResolvedValueOnce(draft);
  edit("데모 계획"); fireEvent.click(send());
  await screen.findByRole("heading", {name:"계획"});
  mode("live"); edit("다른 요청");
  ipc.mockResolvedValueOnce({...draft, mode:"live", status:"needs_clarification",
    taskId:"a2222222-aaaa-4bbb-8ccc-eeeeeeeeeeee",
    markdown:"## 어떤 대상인가요?\n\n|항목|값|\n|---|---|\n|예|값|\n\n<img src=x>\n\n[링크](javascript:noop) ![외부](https://example.com/a)"});
  fireEvent.click(send());
  await screen.findByRole("heading", {name:"어떤 대상인가요?"});
  expect(screen.getByRole("table")).toBeVisible();
  const turns = container.querySelectorAll(".chat-turn");
  expect(turns).toHaveLength(2);
  expect(turns[0]).toHaveTextContent("Demo · 고정 예시");
  expect(turns[1]).toHaveTextContent("Live · 실제 AI");
  expect(turns[1]).toHaveTextContent("원래 요청");
  expect(turns[1].querySelector("img, a[href]")).toBeNull();
  expect(turns[0].getAttribute("data-request-id")).not.toBe(turns[1].getAttribute("data-request-id"));
  expect(ipc).toHaveBeenLastCalledWith("agent_task", {payload:{action:"plan",request:"다른 요청",mode:"live"}});
});

it.each([
  ["이미 AI 작업이 실행 중입니다.", "이미 AI 작업"],
  ["Runtime 시간 초과 또는 프로세스 오류", "시간 초과"],
  [new Error("private test value"), "통신 오류"],
])("WC-T12/14 bridge rejection recovers and keeps failed Live turn", async (reason, label) => {
  render(<App />); mode("live"); edit("작업");
  ipc.mockRejectedValueOnce(reason); fireEvent.click(send());
  await screen.findByText(String(label), {exact:false});
  expect(screen.queryByText(/private test value/)).toBeNull();
  expect(send()).toBeEnabled();
  expect(ipc).toHaveBeenCalledTimes(1);
  mode("demo"); ipc.mockResolvedValueOnce(draft); fireEvent.click(send());
  await screen.findByRole("heading", {name:"계획"});
  expect(screen.getByText("Workflow 생성 실패")).toBeVisible();
});
it("shows only trusted diagnostic labels when graph validation is exhausted", () => {
  const result = validatePlan({ status:"failed", error:"VALIDATION_FAILED",
    validationCodes:["INVALID_PREREQUISITE","BOUNDARY_COUNT","private test value"], message:"private test value" }, "live");
  expect(result).toMatchObject({kind:"failed", message:expect.stringContaining("입력 선행 조건 참조")});
  expect(JSON.stringify(result)).not.toMatch(/private test value|Provider 설정/);
});

it("classifies Provider and Runtime failures without exposing untrusted messages", () => {
  for(const error of ["CONFIG_INVALID","HTTP_401","RUNTIME_TIMEOUT"]) {
    const reply = validatePlan({status:"failed",error,message:"private test value"}, "live");
    expect(reply).toMatchObject({kind:"failed",message:expect.stringContaining(error)});
    expect(JSON.stringify(reply)).not.toContain("private test value");
  }
});
it.each([null, [], "json", {...draft, markdown:"  "}, {...draft, taskId:undefined},
  {...draft, mode:"live"}, {...draft, status:"completed"}, {...draft, status:"needs_review"},
  {...draft, requestId:"unrelated"}, {...draft, inputs:[{required:"yes"}]}, {status:"failed",error:3},
])("WC-T13 invalid plan envelope %#", value => {
  expect(validatePlan(value,"demo")).toMatchObject({kind:"failed",message:expect.stringContaining("형식")});
});

it("keeps a pending plan locked beyond the Core receipt deadline", async () => {
  vi.useFakeTimers();
  try {
    let finish!: (value: unknown) => void;
    ipc.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    render(<App />);
    edit("계획");
    fireEvent.click(send());
    act(() => vi.advanceTimersByTime(11_000));
    expect(screen.getByRole("status")).toHaveTextContent("생성하고 있습니다");
    expect(send()).toBeDisabled();
    await act(async () => finish({status:"failed", error:"RUNTIME_TIMEOUT"}));
    expect(send()).toBeEnabled();
    expect(screen.getByText(/RUNTIME_TIMEOUT/)).toBeVisible();
    expect(ipc).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
