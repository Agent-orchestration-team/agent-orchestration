import { cleanup, render } from "@testing-library/react";
import { expect, it } from "vitest";
import { Status, StepBadge } from "../src/components/ui";

const icon = () => document.querySelector(".status svg")!.getAttribute("class");
const iconOf = (value: string) => {
  cleanup();
  render(<Status value={value} />);
  return icon();
};

// UI spec 5.1 (D25): every badge has the same text color, so the icon must tell "failed" from "needs a look".
it("shows × for a failed run, plan and step, and keeps the warning triangle for the others", () => {
  for (const value of ["failed", "step_failed"]) expect(iconOf(value)).toMatch(/lucide-x\b/);
  for (const value of ["needs_review", "needs_revision", "needs_clarification", "attention", "blocked"]) expect(iconOf(value)).toContain("triangle");
  expect(iconOf("cancelled")).toContain("ban");
  expect(iconOf("waiting_approval")).toContain("user-check");
  cleanup();
  render(<StepBadge step={{ id: "a", name: "a", review: false, status: "Failed" }} />);
  expect(icon()).toMatch(/lucide-x\b/);
});
