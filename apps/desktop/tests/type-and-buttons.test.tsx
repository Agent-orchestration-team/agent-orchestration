import { invoke } from "@tauri-apps/api/core";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "../src/app/App";
import { useWorkspace } from "../src/app/store";
import type { Run } from "../src/domain/workspace";
import waitingReplies from "./fixtures/approval-waiting-reply.json";
import rejectedReplies from "./fixtures/approval-rejected-reply.json";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => true }));
const initial = useWorkspace.getState();
const item = (replies: unknown, at: number) => structuredClone((replies as { reply: { items: Run[] } }[])[at].reply.items[0]);

async function openFlow(run: Run) {
  history.replaceState(null, "", `/runs/${run.taskId}/${run.runId}`);
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    const { action } = (args as { request: { action: string } }).request;
    return { items: action === "get_run" ? [run] : [], warnings: [] };
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "실행 흐름 보기" }));
}
const primary = () => Array.from(document.querySelectorAll("main .button.primary"), button => button.textContent!.trim());

beforeEach(() => {
  cleanup();
  useWorkspace.setState(initial, true);
  localStorage.clear();
});

it("keeps one primary button on the run flow: the decision while it can be made, the result otherwise", async () => {
  await openFlow(item(waitingReplies, 1));
  // No step is chosen yet: there is no primary button, and the button above does not change when one is chosen.
  expect(primary()).toEqual([]);
  expect(screen.getByRole("button", { name: "결과 보기" }).className).toBe("button secondary");
  act(() => useWorkspace.getState().select("review"));
  expect(primary()).toEqual(["승인 제출 · 0개"]);
  expect(screen.getByRole("button", { name: "결과 보기" }).className).toBe("button secondary");
  cleanup();
  useWorkspace.setState(initial, true);
  await openFlow(item(rejectedReplies, 4));
  expect(primary()).toEqual(["결과 보기"]);
});

it("gives every icon button a name and a title", async () => {
  await openFlow(item(waitingReplies, 1));
  const icons = Array.from(document.querySelectorAll<HTMLElement>("main .icon-button"));
  expect(icons.length).toBeGreaterThan(0);
  for (const icon of icons) expect([icon.getAttribute("aria-label"), icon.title]).toEqual([expect.stringMatching(/./), expect.stringMatching(/./)]);
});

it("shows a title as written: its text, its name and what is copied", async () => {
  const title = "시장성·개발 검토 · 작성";
  const run = { ...item(waitingReplies, 1), title };
  history.replaceState(null, "", `/runs/${run.taskId}/${run.runId}`);
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    const { action } = (args as { request: { action: string } }).request;
    return { items: action === "get_run" ? [run] : [], warnings: [] };
  });
  render(<App />);
  const heading = await screen.findByRole("heading", { name: title, level: 1 });
  expect(heading.textContent).toBe(title);
  getSelection()!.selectAllChildren(heading);
  expect(getSelection()!.toString()).toBe(title);
});
