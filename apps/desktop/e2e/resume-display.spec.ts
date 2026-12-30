import { expect, test } from "@playwright/test";

// 이어하기와 관련된 표시(KAN-53)가 새 화면 구성 안에 함께 보이는지 브라우저 미리보기의 고정 자료로 본다.
// 미리보기에 있는 것은 중단된 실행뿐이다. 이어한 실행과 부분 결과는 tests/resume-status.test.tsx가 본다.
test("중단된 실행 예시를 열면 중단 표시가 결과 화면과 실행 흐름의 구성 안에 보인다", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", message => { if (message.type() === "error") problems.push(message.text()); });
  page.on("pageerror", error => problems.push(error.message));
  const main = page.getByRole("main");
  const title = "중단된 실행 예시";

  await page.goto("/runs");
  const row = main.getByRole("region", { name: "확인할 실행 1" }).getByRole("button", { name: title });
  await expect(row).toContainText("중단됨");
  await expect(row).toContainText("중간에 멈췄습니다");
  await expect(row).toContainText("원인 보기");
  await row.click();

  await expect(main.getByRole("heading", { name: title, level: 1 })).toBeVisible();
  // 상태 줄: 배지와 지표가 한 줄에 있다.
  const badge = main.getByText("중단됨", { exact: true });
  const done = main.getByText("1/5 완료 단계");
  const middle = async (item: typeof badge) => { const rect = (await item.boundingBox())!; return rect.y + rect.height / 2; };
  expect(Math.abs((await middle(badge)) - (await middle(done)))).toBeLessThan(4);
  const reason = main.getByRole("heading", { name: "앱이 종료되어 실행이 끝나지 못했습니다." });
  const kept = main.getByText("끝난 단계 1개의 결과는 이 기록에 남아 있습니다.");
  const empty = main.getByText("저장된 결과 문서가 없습니다. 끝난 단계의 결과는 실행 흐름에서 볼 수 있습니다.");
  const record = main.getByRole("heading", { name: "기록", exact: true });
  const rects = await Promise.all([badge, reason, kept, empty].map(async item => (await item.boundingBox())!));
  // 위에서부터 상태 줄, 까닭, 안내, 문서 자리. 기록 번호는 문서의 오른쪽이다.
  for (let i = 1; i < rects.length; i++) expect(rects[i].y).toBeGreaterThanOrEqual(rects[i - 1].y + rects[i - 1].height);
  const side = (await record.boundingBox())!;
  expect(side.x).toBeGreaterThanOrEqual(rects[3].x + rects[3].width);
  expect(Math.abs(side.y - rects[3].y)).toBeLessThan(40);
  // 결과물이 없으면 결과물과 근거를 두지 않고, 저장된 계획이 없으면 다시 실행하는 길도 없다.
  for (const name of ["결과물", "결과의 근거", "다시 실행"]) await expect(main.getByRole("heading", { name, exact: true })).toHaveCount(0);
  await expect(main.getByRole("button", { name: "관련 계획" })).toHaveCount(0);

  await main.getByRole("button", { name: "실행 흐름 보기" }).click();
  await expect(main.getByRole("banner").or(main.locator("header")).getByText("중단됨", { exact: true })).toBeVisible();
  await main.getByRole("button", { name: "Steps", exact: true }).click();
  for (const [step, state] of [["기획안 정리", "완료"], ["기준별 비교", "중단됨"], ["추천안 도출", "대기"], ["보고서 작성", "대기"], ["최종 검토", "대기"]])
    await expect(main.getByRole("button", { name: new RegExp(`${step}.*${state}`) })).toBeVisible();
  expect(problems).toEqual([]);
});
