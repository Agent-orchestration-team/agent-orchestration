import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { keepDots } from "../src/components/keepDots";

const joined = () => Array.from(document.querySelectorAll(".keep-dot"), part => part.textContent);

it("joins a middle dot only to the character before it, so the text after it can wrap", () => {
  render(<p>{keepDots("시장성·개발 난이도 · 비용")}</p>);
  expect(joined()).toEqual(["성·", "도 ·"]);
  // One element, so that a flex container lays the text out as one piece.
  expect(document.querySelector("p")!.childNodes).toHaveLength(1);
});
it("joins repeated dots and leaves a first dot and a text without dots alone", () => {
  render(<><p>{keepDots("가·· 나 · · 다")}</p><p>{keepDots("· 가")}</p><p>{keepDots("비교 보고서")}</p></>);
  expect(joined()).toEqual(["가··", "나 · ·"]);
});
it("keeps the text as written when it is read, named or copied", () => {
  const written = "시장성·개발 검토 · 작성  ·· 😀·" + "가".repeat(200) + "·끝";
  render(<button>{keepDots(written)}</button>);
  const button = screen.getByRole("button");
  expect(button.textContent).toBe(written);
  expect(button).toHaveAccessibleName(written.replace("  ", " "));
  getSelection()!.selectAllChildren(button);
  expect(getSelection()!.toString()).toBe(written);
});
