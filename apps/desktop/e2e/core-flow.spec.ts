import { expect, test, type Page } from "@playwright/test";

// 핵심 흐름 하나를 브라우저 미리보기(Demo)로 끝까지 돌린다. 화면 요소는 사용자가 보는 역할과 이름으로만 찾는다.
// Tauri 창, Rust, Runtime, 실제 모델 호출은 거치지 않는다.
const request = "E2E 확인용 요청: 세 기획안을 비교해 추천안을 골라줘";

// 브라우저 미리보기의 고정 계획(src/platform/browserDemo.fixture.json)이 화면에 보여 주는 이름.
const title = "캡스톤 기획안 비교 및 추천 보고서";
const steps = ["기획안과 조건 입력", "기획안 정리", "기준별 비교", "추천안 도출", "보고서 작성", "최종 검토", "검토된 산출물 전달"];
const connections = 8;
const resultHeading = "일부러 틀린 결과 제목";

const problems: string[] = [];

test.beforeEach(({ page }) => {
  problems.length = 0;
  page.on("console", message => {
    if (message.type() === "error") problems.push(`콘솔 오류: ${message.text()}`);
  });
  page.on("pageerror", error => problems.push(`잡히지 않은 예외: ${error.message}`));
});

test.afterEach(() => {
  expect(problems, "흐름이 도는 동안 브라우저 콘솔 오류와 잡히지 않은 예외가 없어야 한다").toEqual([]);
});

async function openFromMenu(page: Page, name: "Runs" | "Artifacts") {
  await page.getByRole("navigation", { name: "주요 메뉴" }).getByRole("button", { name, exact: true }).click();
  // 메뉴에 마우스를 올려 두면 옵션 패널이 목록을 덮는다. 사용자처럼 본문으로 마우스를 옮겨 닫는다.
  await page.getByRole("main").hover();
  await expect(page.getByRole("main").getByRole("heading", { name, level: 1 })).toBeVisible();
}

test("요청을 입력해 계획을 승인하면 결과가 나오고 Runs와 Artifacts에서 다시 열린다", async ({ page }) => {
  const main = page.getByRole("main");
  const resultDocument = main.getByRole("article").getByRole("heading", { name: resultHeading });

  await test.step("요청을 입력하면 그 요청이 담긴 계획과 흐름도가 나온다", async () => {
    await page.goto("/");
    await main.getByRole("textbox", { name: "업무 요청" }).fill(request);
    await main.getByRole("button", { name: "계획 생성" }).click();

    await expect(main.getByRole("heading", { name: title, level: 1 })).toBeVisible();
    await expect(main.getByText(request, { exact: true })).toBeVisible();
    const graph = main.getByRole("application");
    for (const step of steps) await expect(graph.getByText(step, { exact: true })).toBeVisible();
    // 연결선은 카드가 실제 크기로 그려진 뒤에만 생긴다.
    await expect(graph.getByRole("group", { name: /^Edge from / })).toHaveCount(connections);
  });

  await test.step("계획을 승인해 실행하면 결과 문서가 나온다", async () => {
    await main.getByRole("button", { name: "Workflow 실행" }).click();
    await page.getByRole("dialog", { name: "실행 전 확인" }).getByRole("button", { name: "실행 승인" }).click();
    // Demo 실행은 단계마다 진행을 보여 주느라 약 5초 걸린다. 결과가 나오는 즉시 넘어간다.
    await expect(resultDocument).toBeVisible({ timeout: 20_000 });
  });
  const runUrl = page.url();

  await test.step("Runs에서 방금 실행한 것을 다시 연다", async () => {
    await openFromMenu(page, "Runs");
    await main.getByRole("button", { name: title }).click();
    await expect(page).toHaveURL(runUrl);
    await expect(resultDocument).toBeVisible();
  });

  await test.step("Artifacts에서 그 실행의 결과물을 다시 연다", async () => {
    await openFromMenu(page, "Artifacts");
    await main.getByRole("listbox", { name: "결과물" }).getByRole("option", { name: title }).click();
    const preview = main.getByRole("region", { name: "결과물 미리보기" });
    await expect(preview.getByRole("heading", { name: resultHeading })).toBeVisible();
    await preview.getByRole("button", { name: "실행 보기" }).click();
    await expect(page).toHaveURL(runUrl);
    await expect(resultDocument).toBeVisible();
  });
});
