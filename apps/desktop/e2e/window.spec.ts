import { expect, test, type Locator, type Page } from "@playwright/test";

// 배치와 포커스는 브라우저에서만 드러난다. 가장 작은 앱 창(960×600)에서 브라우저 미리보기로 본다.
test.use({ viewport: { width: 960, height: 600 } });

const title = "캡스톤 기획안 비교 및 추천 보고서";
const main = (page: Page) => page.getByRole("main");
const box = async (item: Locator) => (await item.boundingBox())!;

async function plan(page: Page) {
  await page.goto("/");
  // 앱과 같은 창틀로 본다. 브라우저 미리보기의 바깥 여백이 있으면 본문이 앱보다 38px 좁다.
  await page.evaluate(() => document.documentElement.classList.add("native-app"));
  await main(page).getByRole("textbox", { name: "업무 요청" }).fill("세 기획안을 비교해줘");
  await main(page).getByRole("button", { name: "계획 생성" }).click();
  await expect(main(page).getByRole("heading", { name: title, level: 1 })).toBeVisible();
}

async function search(page: Page) {
  await page.getByRole("button", { name: "검색", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Workspace 검색" });
  await expect(dialog.getByRole("textbox")).toBeFocused();
  return dialog;
}

test("결과 화면의 상태 줄은 좁은 창에서도 한 줄이고 Demo 안내의 전체 문장이 남는다", async ({ page }) => {
  await plan(page);
  await main(page).getByRole("button", { name: "실행", exact: true }).click();
  await page.getByRole("dialog", { name: "실행 전 확인" }).getByRole("button", { name: "실행 승인" }).click();
  const notice = main(page).getByTitle("Demo의 고정 응답이며 실제 AI 답변이 아닙니다");
  await expect(notice).toBeVisible({ timeout: 20_000 });
  await expect(notice).toHaveText("Demo의 고정 응답이며 실제 AI 답변이 아닙니다");
  const line = notice.locator("..");
  const lines = () => line.evaluate(element => {
    const middles = Array.from(element.children, item => item.getBoundingClientRect()).map(rect => rect.top + rect.height / 2);
    return { apart: Math.max(...middles) - Math.min(...middles), height: element.getBoundingClientRect().height };
  });

  // 넓은 창에서는 문장 전체가 보인다.
  await page.setViewportSize({ width: 1440, height: 900 });
  const rest = notice.getByText("이며 실제 AI 답변이 아닙니다");
  expect((await box(rest)).width).toBeGreaterThan(100);
  const { height } = await lines();

  await page.setViewportSize({ width: 960, height: 600 });
  await page.getByRole("button", { name: "사이드바 표시 또는 숨김" }).click();
  await expect(page.getByRole("region", { name: "최근 실행" })).toBeVisible();
  expect((await box(rest)).width).toBeLessThanOrEqual(1);
  expect(await notice.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  // 미리보기에 없는 가장 긴 줄: 부분 결과 배지, 두 자리 단계 수, 뺀 단계.
  for (const longest of [false, true]) {
    if (longest)
      await line.evaluate(element => {
        element.children[0].insertAdjacentHTML("beforeend", '<span class="pill">부분 결과</span>');
        element.children[1].querySelector("b")!.textContent = "12/12";
        element.children[1].insertAdjacentHTML("afterend", "<span><b>1</b> 뺀 단계</span>");
        element.children[4].querySelector("b")!.textContent = "12";
      });
    const now = await lines();
    expect(now.apart).toBeLessThan(4);
    expect(now.height).toBeLessThanOrEqual(height + 1);
  }
});

test("검색에서 연 화면은 제목으로, 그냥 닫으면 검색 버튼으로 포커스가 간다", async ({ page }) => {
  await plan(page);
  const button = page.getByRole("button", { name: "검색", exact: true });
  const heading = (name: string) => main(page).getByRole("heading", { name, level: 1 });

  await (await search(page)).getByRole("button", { name: /중단된 실행 예시/ }).click();
  await expect(heading("중단된 실행 예시")).toBeFocused();

  const result = (await search(page)).getByRole("button", { name: new RegExp(title) });
  await page.keyboard.type("캡스톤");
  await expect(result).toHaveCount(1);
  await page.keyboard.press("Tab");
  await expect(result).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(heading(title)).toBeFocused();

  // 지금 보고 있는 것을 다시 열어도 같다.
  await (await search(page)).getByRole("button", { name: new RegExp(title) }).click();
  await expect(heading(title)).toBeFocused();

  await search(page);
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  await (await search(page)).getByRole("button", { name: "닫기" }).click();
  await expect(button).toBeFocused();
});

test("키보드로 간 카드는 패널에 가리지 않고, 마우스로 고를 때는 흐름도가 그대로다", async ({ page }) => {
  await plan(page);
  const canvas = main(page).getByRole("application");
  const view = canvas.locator(".react-flow__viewport");
  const place = () => view.evaluate(element => (element as HTMLElement).style.transform);
  const zoom = async () => (await place()).match(/scale\((.+)\)/)![1];
  // 포커스 고리는 카드 밖 5px까지 그린다.
  const cut = async (card: Locator) => {
    const [area, item] = [await box(canvas), await box(card)];
    return item.x - 5 < area.x || item.y - 5 < area.y || item.x + item.width + 5 > area.x + area.width || item.y + item.height + 5 > area.y + area.height;
  };

  // 가장 넓은 패널. 폭 안내는 한 줄이다.
  const edge = page.getByRole("separator", { name: "패널 폭 조절" });
  await edge.focus();
  await page.keyboard.press("End");
  await expect(edge).toHaveAttribute("aria-valuetext", "433px");
  const width = edge.getByText("433px");
  await expect(width).toBeVisible();
  expect(await width.evaluate(element => {
    const text = document.createRange();
    text.selectNodeContents(element);
    return new Set(Array.from(text.getClientRects(), rect => rect.top)).size;
  })).toBe(1);

  const cards = canvas.locator(".react-flow__node");
  const count = await cards.count();
  const hidden: number[] = [];
  for (let i = 0; i < count; i++) if (await cut(cards.nth(i))) hidden.push(i);
  expect(hidden.length).toBeGreaterThan(0);

  const start = await place();
  const part = await box(cards.nth(hidden[0]));
  await page.mouse.click(part.x + 12, part.y + 30);
  await expect(cards.nth(hidden[0])).toHaveClass(/selected/);
  expect(await place()).toBe(start);

  const scale = await zoom();
  await main(page).getByRole("button", { name: "Canvas", exact: true }).focus();
  const reached = new Set<string>();
  for (let i = 0; i < 40 && reached.size < count; i++) {
    await page.keyboard.press("Tab");
    const card = canvas.locator(".react-flow__node:focus");
    if (!(await card.count())) continue;
    reached.add((await card.getAttribute("data-id"))!);
    expect(await cut(card), `${await card.getAttribute("data-id")} 카드가 잘림`).toBe(false);
    expect(await zoom()).toBe(scale);
  }
  expect(reached.size).toBe(count);
  expect(await place()).not.toBe(start);
});
