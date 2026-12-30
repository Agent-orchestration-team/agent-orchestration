import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import MarkdownContent from "../src/components/markdown/MarkdownContent";
import { workflowMarkdown } from "./fixtures/workflowMarkdown";


it("MD-T01 headings 1–6, emphasis, inline code, rule and strike", () => {
  const { container } = render(<MarkdownContent content={Array.from({length: 6}, (_, i) => "#".repeat(i + 1) + " 제목" + i).join("\n\n") + "\n\n**굵게** *기울임* ~~취소~~ \u0060inline\u0060\n\n---"} />);
  for (let i = 1; i <= 6; i++) expect(screen.getByRole("heading", {level: i})).toBeVisible();
  for (const tag of ["strong", "em", "del", "code", "hr"]) expect(container.querySelector(tag)).not.toBeNull();
});
it("MD-T02 nested lists, tasks and quote", () => {
  const { container } = render(<MarkdownContent content={"1. 순서\n   - 중첩\n\n- [x] 완료\n- [ ] 대기\n\n> 인용"} />);
  expect(container.querySelector("ol ul li")).toHaveTextContent("중첩");
  expect(container.querySelector("blockquote")).toHaveTextContent("인용");
  const checks = screen.getAllByRole("checkbox");
  expect(checks[0]).toBeChecked(); expect(checks[1]).not.toBeChecked();
  checks.forEach(check => expect(check).toBeDisabled());
});
it("MD-T03 fixture GFM table has semantic cells and focusable wrapper", () => {
  render(<MarkdownContent content={workflowMarkdown} />);
  expect(screen.getAllByRole("columnheader")).toHaveLength(3);
  expect(screen.getAllByRole("row")).toHaveLength(4);
  expect(screen.getByRole("region", {name: "Markdown 표"})).toHaveAttribute("tabindex", "0");
});
it("MD-T11 a long word in a table may break, other words and the text stay as they are", () => {
  const long = "가".repeat(400);
  const { container } = render(<MarkdownContent content={`${long}\n\n| 후보 | 비고 |\n| --- | --- |\n| 개인정보처리방침 | 앞 ${long} **${long}** 뒤 |`} />);
  const cells = container.querySelectorAll("td");
  expect(cells[0].innerHTML).toBe("개인정보처리방침");
  expect(cells[1].textContent).toBe(`앞 ${long} ${long} 뒤`);
  expect(Array.from(container.querySelectorAll(".long-word"), word => word.textContent)).toEqual([long, long]);
  expect(container.querySelector("p")!.innerHTML).toBe(long);
});
it("MD-T12 bold text in a table looks like bold text in the body", async () => {
  // Vitest leaves imported CSS empty, so the files are read.
  const { readFileSync } = await vi.importActual<{ readFileSync(path: string, encoding: "utf8"): string }>("node:fs");
  const style = document.createElement("style");
  style.textContent = ["src/styles.css", "src/components/markdown/markdown.css"].map(path => readFileSync(path, "utf8")).join("\n");
  document.head.append(style);
  try {
    const { container } = render(<div className="document"><MarkdownContent content={"본문의 **굵은 글자**\n\n| 후보 | 비고 |\n| --- | --- |\n| **추천** | 보통 |"} /></div>);
    const look = (selector: string) => {
      const { color, fontWeight } = getComputedStyle(container.querySelector(selector)!);
      return { color, fontWeight };
    };
    expect(look("td strong")).toEqual(look("p strong"));
    expect(look("td")).toEqual(look("p"));
  } finally {
    style.remove();
  }
});
it("MD-T04 code preserves whitespace and newlines", () => {
  const code = "function test() {\n  return 1;\n}\n";
  const { container } = render(<MarkdownContent content={"\u0060\u0060\u0060js\n" + code + "\u0060\u0060\u0060"} />);
  expect(container.querySelector("pre code")?.textContent).toBe(code);
  expect(screen.getByLabelText("코드 블록")).toHaveAttribute("tabindex", "0");
});
it("MD-T05 long content remains complete (layout measured separately)", () => {
  const long = "A".repeat(5000);
  const { container } = render(<MarkdownContent content={long + "\n\n\u0060\u0060\u0060\n" + long + "\n\u0060\u0060\u0060"} />);
  expect(container.querySelector("p")?.textContent).toBe(long);
  expect(container.querySelector("pre code")?.textContent).toBe(long + "\n");
});
it("MD-T06 raw HTML, unsafe URLs and external images are inert", () => {
  const { container } = render(<MarkdownContent content={'<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[bad](javascript:alert%281%29) [data](data:text/html,test) [file](file:///C:/test) [relative](/x)\n\n![tracking](https://example.com/pixel.png)\n\n[good](https://example.com/path)'} />);
  expect(container.querySelector("script,img,iframe")).toBeNull();
  expect(screen.getAllByRole("link")).toHaveLength(1);
  const link = screen.getByRole("link", {name: "good"});
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  expect(link).toHaveAttribute("target", "_blank");
  expect(link).toHaveAttribute("referrerpolicy", "no-referrer");
  expect(screen.getByText(/이미지 자동 로딩 안 함/)).toBeVisible();
});
it("MD-T09 empty strings render safely", () => {
  const {container} = render(<MarkdownContent content="" />);
  expect(container.querySelector(".markdown-content")).toBeEmptyDOMElement();
});
it("MD-T10 repeat updates and artifact page changes", () => {
  const {rerender} = render(<MarkdownContent content={workflowMarkdown} />);
  rerender(<MarkdownContent content="# 두 번째" />);
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByRole("heading", {name:"두 번째"})).toBeVisible();
  rerender(<MarkdownContent content={workflowMarkdown} />);
  expect(screen.getAllByRole("table")).toHaveLength(1);
});
it.each([
  ["**「요약」**입니다", "「요약」", "「요약」입니다"],
  ['**"요약"**입니다', '"요약"', '"요약"입니다'],
  ["**요약(안)**은 봅니다", "요약(안)", "요약(안)은 봅니다"],
  ["결과는**「요약」**입니다", "「요약」", "결과는「요약」입니다"],
])("makes %s bold although Hangul follows or precedes the punctuation", (content, bold, whole) => {
  const { container } = render(<MarkdownContent content={content} />);
  expect(Array.from(container.querySelectorAll("strong"), item => item.textContent)).toEqual([bold]);
  expect(container.querySelector("p")?.textContent).toBe(whole);
});
it.each([
  ["수량*(단가+배송비)*할인율", "수량*(단가+배송비)*할인율"],
  ["2 ** 3 ** (가)", "2 ** 3 ** (가)"],
  ["면적**(가로)", "면적**(가로)"],
  ["*「요약」***입니다", "*「요약」***입니다"],
  ["결과는***「요약」* 입니다", "결과는***「요약」* 입니다"],
  ["**「요약」***입니다", "**「요약」***입니다"],
  ["*「요약」**입니다", "*「요약」**입니다"],
  ["***「요약」***입니다", "***「요약」***입니다"],
  ["\\*\\*「요약」\\*\\*입니다", "**「요약」**입니다"],
  ["`**「요약」**입니다`", "**「요약」**입니다"],
  ["```\n**「요약」**입니다\n```", "**「요약」**입니다\n"],
])("keeps the asterisks of %s", (content, shown) => {
  const { container } = render(<MarkdownContent content={content} />);
  expect(container.querySelector("strong, em")).toBeNull();
  expect(container.querySelector("code, p")?.textContent).toBe(shown);
});
