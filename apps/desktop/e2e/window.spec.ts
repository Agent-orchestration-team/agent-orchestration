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

/** 화면 낭독기가 읽는 글: 접근성 트리에 있는 글 조각과, 그 위에 덧붙은 이름과 설명. */
async function spoken(page: Page, selector: string) {
  const tree = await page.context().newCDPSession(page);
  const { root } = await tree.send("DOM.getDocument");
  const { nodeId } = await tree.send("DOM.querySelector", { nodeId: root.nodeId, selector });
  const nodes = (await tree.send("Accessibility.queryAXTree", { nodeId })).nodes.filter(node => !node.ignored);
  await tree.detach();
  return nodes.filter(node => node.role?.value !== "InlineTextBox").flatMap(node => [node.name?.value, node.description?.value]).filter(Boolean);
}

test("결과 화면의 상태 줄은 좁은 창에서도 한 줄이고 Demo 안내의 전체 문장이 남는다", async ({ page }) => {
  await plan(page);
  await main(page).getByRole("button", { name: "실행", exact: true }).click();
  await page.getByRole("dialog", { name: "실행 전 확인" }).getByRole("button", { name: "실행 승인" }).click();
  const sentence = "Demo의 고정 응답이며 실제 AI 답변이 아닙니다";
  const full = main(page).getByText(sentence, { exact: true });
  await expect(full).toBeVisible({ timeout: 20_000 });
  const notice = full.locator("..");
  const line = notice.locator("..");
  const lines = () => line.evaluate(element => {
    const middles = Array.from(element.children, item => item.getBoundingClientRect()).map(rect => rect.top + rect.height / 2);
    return { apart: Math.max(...middles) - Math.min(...middles), height: element.getBoundingClientRect().height };
  });

  // 안내와 시각은 넓으면 전체가, 좁으면 줄인 글이 보인다. 읽는 글은 늘 끊기지 않은 전체 하나이고, 보이는 글의 title도 전체다.
  const time = line.locator("time");
  const fullTime = (await time.locator("span").first().textContent())!;
  expect(fullTime).toMatch(/^\d{4}\. \d{1,2}\. \d{1,2}\. 오[전후] \d{1,2}:\d\d:\d\d$/);
  const shown = (item: Locator) => item.locator("span").evaluateAll(parts => parts
    .filter(part => part.getBoundingClientRect().width > 1).map(part => [part.textContent, part.getAttribute("title")]));
  const expectTexts = async (wide: boolean) => {
    expect(await spoken(page, ".result-metrics > small")).toEqual([sentence]);
    expect(await spoken(page, ".result-metrics > time")).toEqual([fullTime]);
    expect(await shown(notice)).toEqual([[wide ? sentence : "Demo 고정 응답", sentence]]);
    expect(await shown(time)).toEqual([[wide ? fullTime : fullTime.replace(/^\d+\. |:\d+$/g, ""), fullTime]]);
  };

  await page.setViewportSize({ width: 1440, height: 900 });
  const gap = () => line.evaluate(element => getComputedStyle(element).columnGap);
  const whole = () => notice.evaluate(element => element.scrollWidth <= element.clientWidth);
  await expectTexts(true);
  const { height } = await lines();

  await page.setViewportSize({ width: 960, height: 600 });
  await page.getByRole("button", { name: "사이드바 표시 또는 숨김" }).click();
  await expect(page.getByRole("region", { name: "최근 실행" })).toBeVisible();
  await expectTexts(false);
  // 미리보기에 없는 가장 긴 줄: 부분 결과 배지, 두 자리 단계 수, 뺀 단계, 두 자리 시각. CI의 글꼴은 앱보다 넓다.
  for (const longest of [false, true]) {
    if (longest)
      await line.evaluate(element => {
        element.children[0].insertAdjacentHTML("beforeend", '<span class="pill">부분 결과</span>');
        element.children[1].querySelector("b")!.textContent = "12/12";
        element.children[1].insertAdjacentHTML("afterend", "<span><b>1</b> 뺀 단계</span>");
        element.children[4].querySelector("b")!.textContent = "12";
        element.querySelector("time [aria-hidden]")!.textContent = "12. 30. 오후 12:44";
      });
    const now = await lines();
    expect(now.apart).toBeLessThan(4);
    expect(now.height).toBeLessThanOrEqual(height + 1);
    expect(await whole(), "Demo 안내의 끝이 잘림").toBe(true);
  }

  // 같은 창에서도 사이드바를 여닫으면 본문 폭이 1000px을 넘나든다.
  await page.setViewportSize({ width: 1100, height: 700 });
  for (const wide of [false, true, false]) {
    // 사이드바는 천천히 여닫히므로 폭이 자리를 잡은 뒤에 잰다.
    await expect.poll(async () => (await box(main(page))).width >= 1000).toBe(wide);
    expect(await gap()).toBe(wide ? "16px" : "10px");
    expect((await shown(notice))[0][0]).toBe(wide ? sentence : "Demo 고정 응답");
    await page.getByRole("button", { name: "사이드바 표시 또는 숨김" }).click();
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

  // 앱 창(WebKit)에서는 마우스로 누른 버튼에 포커스가 가지 않는다. Chromium에서도 같은 상태를 만든다.
  await button.evaluate(element => element.addEventListener("mousedown", event => event.preventDefault()));
  for (const close of ["Escape", "닫기"]) {
    await heading(title).focus();
    const dialog = await search(page);
    if (close === "Escape") await page.keyboard.press("Escape");
    else await dialog.getByRole("button", { name: close }).click();
    await expect(dialog).toBeHidden();
    await expect(button, close).toBeFocused();
  }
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

  // 첫 카드가 완전히 밖으로 나가게 빈 곳을 끌어 둔다. 흐름도의 시작 자리에서 왼쪽 위 모서리는 비어 있다.
  const area = await box(canvas);
  await page.mouse.move(area.x + 5, area.y + 5);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width - 5, area.y + area.height - 5, { steps: 5 });
  await page.mouse.up();
  expect((await box(cards.first())).x).toBeGreaterThan(area.x + area.width);

  const scale = await zoom();
  await main(page).getByRole("button", { name: "Canvas", exact: true }).focus();
  const reached = new Set<string>();
  // 잘린 만큼만 움직인다: 움직인 쪽은 가장자리에서 12px, 움직이지 않은 쪽은 이미 12px 넘게 안에 있던 것이다.
  const moves = { part: 0, whole: 0 };
  const shift = async () => (await place()).match(/-?[\d.]+(?=px)/g)!.map(Number);
  const settle = async (card: Locator, before: number[]) => {
    const [area, item, after] = [await box(canvas), await box(card), await shift()];
    const sides = [[item.x - area.x, item.width, area.width], [item.y - area.y, item.height, area.height]];
    const outside = sides.map(([start, length, space], axis) => {
      const [far, moved] = [space - start - length, after[axis] - before[axis]];
      if (moved) expect(moved > 0 ? start : far, `${axis ? "세로" : "가로"} ${moved}px 뒤의 여백`).toBeCloseTo(12, 0);
      else expect(Math.min(start, far)).toBeGreaterThan(11.5);
      return start - moved >= space || start - moved + length <= 0;
    });
    if (after.some((value, axis) => value !== before[axis])) moves[outside.some(Boolean) ? "whole" : "part"]++;
  };
  for (let i = 0; i < 40 && reached.size < count; i++) {
    const before = await shift();
    await page.keyboard.press("Tab");
    const card = canvas.locator(".react-flow__node:focus");
    if (!(await card.count())) continue;
    reached.add((await card.getAttribute("data-id"))!);
    // 멀리 있는 카드로 가면 브라우저가 흐름도 칸을 잠깐 스크롤하고, React Flow가 곧 되돌린다.
    await expect.poll(() => canvas.evaluate(element => [element.scrollLeft, element.scrollTop])).toEqual([0, 0]);
    expect(await cut(card), `${await card.getAttribute("data-id")} 카드가 잘림`).toBe(false);
    expect(await zoom()).toBe(scale);
    await settle(card, before);
  }
  expect(moves.part).toBeGreaterThan(0);
  expect(moves.whole).toBeGreaterThan(0);
  expect(reached.size).toBe(count);
  expect(await place()).not.toBe(start);
});
