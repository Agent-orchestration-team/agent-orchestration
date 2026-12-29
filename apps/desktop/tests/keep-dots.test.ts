import { describe, expect, it } from "vitest";
import { keepDots } from "../src/components/keepDots";

describe("keepDots", () => {
  it("joins a middle dot to the text before it and leaves the text after it free to wrap", () => {
    expect(keepDots("IN · market")).toBe("IN\u00a0· market");
    expect(keepDots("시장성·개발 난이도")).toBe("시장성\u2060·개발 난이도");
  });
  it("leaves text without a middle dot as it is", () => {
    expect(keepDots("비교 보고서")).toBe("비교 보고서");
  });
});
