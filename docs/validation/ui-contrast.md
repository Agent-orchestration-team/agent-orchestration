# 글자와 포커스 표시의 대비 검증 (KAN-80)

2026-12-29 · 바꾸기 전 기준 `e034924`(화면 코드는 `6c70037`과 같음) · 화면 기준은 [UI 명세](../design/ui-spec.md) 5.1·5.2·7.1, 8장 D24~D28·D30.

배지·보조 글자·오류 문구의 색과 포커스 표시를 명세의 색으로 바꾸고, 실행 중 화면의 건너뛴 카드와 실행 단위·계획의 「실패」 아이콘을 명세에 맞췄다. 새 색은 없다.

## 실제 / 고정 예시 / 미확인

| 구분 | 내용 |
| --- | --- |
| 계산 | 화면 구조를 옮긴 임시 HTML에 실제 CSS를 붙여 헤드리스 Chrome이 계산한 색으로 쟀다. WCAG 2.x 상대 휘도 식이고 투명도는 바탕과 섞었다 |
| 고정 예시 | 브라우저 미리보기(1280×860, 헤드리스 Chrome). Demo에 없는 상태(실패·승인 대기·취소·건너뜀 등)는 손으로 만든 기록과 단계 이벤트를 임시 폴더의 빌드에 넣어 그렸다. 70개 장면의 기록과 스크립트는 저장소에 없다. 대표 장면을 다시 여는 방법은 아래 「다시 재는 방법」에 있다 |
| 미확인 | 실제 Tauri 창(macOS·Windows), WebView의 기본색, Live 실행 |

## 결과

| 잰 것 | 바꾸기 전 | 바꾼 뒤 |
| --- | --- | --- |
| 임시 HTML의 글자(기준 4.5:1) | 118자리 미달 | 8자리 미달. 모두 건너뛴 카드의 머리 글자와 이름(1.84~2.37, D24·D28의 예외) |
| 임시 HTML의 포커스 표시(기준 3:1) | 45자리 미달, 단계 카드는 표시 없음 | 미달 0. 밝은 바탕 3.55~4.26, 어두운 토스트 3.27 |
| 미리보기 70개 장면의 글자(활성 요소) | 건너뛴 카드 말고도 배지·보조 글자 전반이 미달 | 건너뛴 카드의 머리 글자와 이름, 빈 화면의 장식 기호 `◇`만 남음 |
| 미리보기에서 Tab으로 옮긴 포커스 | 고리 `#9e9482`, 카드·연결선 표시 없음, 검색 칸·연결 창 선택 칸 1.27 | 모두 `#81796e`, 3.55~4.26 |

- 흐리지 않은 글자 가운데 가장 낮은 값은 4.52(미색 바탕의 본문 회색)다. 기준을 넘다가 못 미치게 된 글자는 없다.
- 전부터 기준을 넘었는데 색이 함께 바뀐 글자는 Preview의 「요청」 이름표 하나다(4.51 → 4.73, 같은 `.field-label`).
- 비활성 버튼·칸의 글자는 기준의 예외라 세지 않았다.
- `◇`(`.empty-symbol`, 1.97~2.07)는 제목 위의 장식이라 명세에 색이 없다. 바꾸지 않았다.

### 미리보기에서 잰 대표 자리

| 자리 | 색 / 바탕 | 값 |
| --- | --- | --- |
| Home 맨 아래 줄(미리보기 안내) | `#787268` / `#faf9f6` | 4.53 |
| Home 요청 입력의 안내 글자 | `#787268` / `#fffefc` | 4.73 |
| 아이콘 레일의 계정 글자 | `#464137` / `#cbc6bb` | 5.95 |
| 실행 전 확인 창의 판정 | `#5f7350` / `#faf9f6` | 4.92 |
| 배지·꼬리표(계산) | `#68583c` / 상태별 바탕 | 5.29~5.70 |

### 포커스 표시가 없던 네 자리

| 자리 | 지금 |
| --- | --- |
| 단계 카드 | 카드 모서리에 맞춘 고리 |
| 연결선 | 선을 둘러싼 네모 고리. 연결선이 카드 밑에 그려져 카드에 닿는 부분은 가려진다. 거의 곧은 선은 얇은 띠로 보인다 |
| 목록 검색 칸 | 바깥 상자의 테두리 |
| 연결 창의 선택 칸 | 테두리 |

Canvas의 고리는 화면 배율을 따라 함께 줄고 커진다.

## 화면

| 화면 | 바꾸기 전 | 바꾼 뒤 |
| --- | --- | --- |
| 실패한 실행의 흐름: 배지와 「실패」 아이콘, 보조 글자, 오류 개입 상자 | ![바꾸기 전 실패한 실행](kan-80/before-failed-run.png) | ![바꾼 뒤 실패한 실행](kan-80/after-failed-run.png) |
| 실행 중 건너뛴 카드의 원인 한 줄, 단계 카드(WORK STEP 02)의 키보드 포커스 | ![바꾸기 전 건너뛴 카드](kan-80/before-skipped-focus.png) | ![바꾼 뒤 건너뛴 카드와 포커스 고리](kan-80/after-skipped-focus.png) |

## 다시 재는 방법

위의 70개 장면은 그때 임시로 만든 것이라 저장소에 없다. 아래는 대표 장면만 다시 여는 절차다. 미리보기 코드를 잠깐 고치므로 **새 임시 폴더의 체크아웃에서** 하고, 고친 것은 커밋하지 않는다.

### 1. 장면 넣기

아래 패치를 clone한 폴더에 `scenes.patch`로 저장하고 넣는다. PR #170이 병합되기 전에는 `develop` 대신 `fix/KAN-80-ui-contrast`를 받는다. 코드가 바뀌어 `git apply`가 되지 않으면 같은 함수에 손으로 넣는다.

- `platform/browserDemo.ts`의 `query()`, `get_run`: Demo 실행 기록의 값을 `scenes`의 값으로 덮는다. 실패(끝난 기록의 건너뜀 포함), 승인 대기, 취소가 있다.
- `platform/previewProgress.ts`의 `previewProgress()`: 실패와 건너뜀 이벤트를 보내고 그 상태로 머문다.
- 어느 장면을 열지는 브라우저의 `sessionStorage.scene`이 정한다. 값이 없으면 원래 Demo와 같다.

```diff
diff --git a/apps/desktop/src/platform/browserDemo.ts b/apps/desktop/src/platform/browserDemo.ts
index eb47801..24d7bcb 100644
--- a/apps/desktop/src/platform/browserDemo.ts
+++ b/apps/desktop/src/platform/browserDemo.ts
@@ -14,4 +14,25 @@ const root = "browser-preview";
 const graph = fixture.graph as Graph;
 const steps = fixture.steps as Step[];
+const states = (value: Record<string, string>) => Object.entries(value).map(([node_id, status]) => ({ node_id, status, attempts: [] }));
+const scenes: Record<string, object> = {
+  failed: {
+    status: "failed", error: "API_HTTP_500", files: [], output: {}, steps: steps.slice(0, 1),
+    node_runs: [...states({ summarize: "completed", compare: "failed" }),
+      ...["recommend", "write", "review"].map(node_id => ({ node_id, status: "blocked", blocked_by: ["compare"], attempts: [] }))],
+  },
+  waiting: {
+    status: "waiting_approval", files: [], output: {}, steps: steps.slice(0, 2),
+    node_runs: [...states({ summarize: "completed", compare: "completed" }),
+      { node_id: "recommend", status: "waiting_approval", attempts: [], approval_request: {
+        requested_at: "2026-12-29T01:00:00.000Z", reason: "보내기 전에 확인",
+        input_refs: { data: { node_id: "compare", port: "result", step_index: 1 } },
+        reject_impact: { blocked: ["write"], partial: [], final_review_blocked: true } } },
+      ...states({ write: "pending", review: "pending" })],
+  },
+  cancelled: {
+    status: "cancelled", error: "CANCELLED", files: [], output: {}, steps: steps.slice(0, 1),
+    node_runs: states({ summarize: "completed", compare: "cancelled", recommend: "skipped", write: "skipped", review: "skipped" }),
+  },
+};
 const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

@@ -99,5 +120,5 @@ export const browserDemo = {
         const run = task.runs.find(item => item.runId === request.runId);
         if (!run) throw "MISSING";
-        items.push({ ...runs(task).find(item => item.runId === run.runId), steps, graph, output: fixture.output, error: null });
+        items.push({ ...runs(task).find(item => item.runId === run.runId), steps, graph, output: fixture.output, error: null, ...scenes[sessionStorage.scene] });
         break;
       }
diff --git a/apps/desktop/src/platform/previewProgress.ts b/apps/desktop/src/platform/previewProgress.ts
index 80cd605..d4145b7 100644
--- a/apps/desktop/src/platform/previewProgress.ts
+++ b/apps/desktop/src/platform/previewProgress.ts
@@ -5,9 +5,17 @@ export async function previewProgress(graph: Graph, requestId: string, runId: st
   let sequence = 0;
   const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
-  const send = (stepId: string, status: "Running" | "Completed") => {
+  const send = (stepId: string, status: string, reason?: string) => {
     publish({
-      protocolVersion: 1, type: "event", event: "step.status", requestId, runId, sequence: ++sequence, stepId, status,
+      protocolVersion: 1, type: "event", event: "step.status", requestId, runId, sequence: ++sequence, stepId, status, reason,
     });
   };
+  if (sessionStorage.scene === "live") {
+    send("summarize", "Running");
+    send("summarize", "Completed");
+    send("compare", "Running");
+    send("compare", "Failed");
+    for (const id of ["recommend", "write", "review"]) send(id, "Skipped", "upstream_failed");
+    await new Promise(() => {}); // 화면이 이 상태에 머문다
+  }
   for (const step of graph.nodes) {
     if (step.type !== "work_step") continue;
```

```sh
git clone -b develop https://github.com/Agent-orchestration-team/agent-orchestration.git && cd agent-orchestration
git apply scenes.patch
pnpm install --frozen-lockfile --ignore-scripts
pnpm dev   # http://localhost:1420
```

### 2. 재는 함수

개발자 도구의 콘솔에 붙여 넣는다. 새로 고치면 다시 붙여 넣는다. 글자색과 바탕은 계산된 스타일(`getComputedStyle`)에서 읽고, 투명한 바탕과 투명도(`opacity`)는 조상으로 올라가며 뒤 바탕과 섞는다. 대비는 WCAG 2.x 식 `(밝은 쪽 휘도 + 0.05) / (어두운 쪽 휘도 + 0.05)`다.

```js
const rgba = s => { const [r, g, b, a = 1] = s.match(/[\d.]+/g).map(Number); return [r, g, b, a]; };
const over = (top, back) => { const a = top[3] + back[3] * (1 - top[3]); return a ? [0, 1, 2].map(i => (top[i] * top[3] + back[i] * back[3] * (1 - top[3])) / a).concat(a) : [0, 0, 0, 0]; };
const light = c => { const [r, g, b] = c.slice(0, 3).map(v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return ((x + 0.05) / (y + 0.05)).toFixed(2); };
const hex = c => "#" + c.slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, "0")).join("");
function seen(el, color) { // 투명도까지 섞어 실제로 보이는 [색, 바탕]
  let front = color, back = [0, 0, 0, 0];
  for (let e = el; e; e = e.parentElement) {
    const style = getComputedStyle(e), own = rgba(style.backgroundColor), fade = c => [...c.slice(0, 3), c[3] * style.opacity];
    front = fade(over(front, own)); back = fade(over(back, own));
  }
  return [front, back].map(c => over(c, [255, 255, 255, 1]));
}
function text(selector, word = "", pseudo) { // 글자: 기준 4.5
  const el = [...document.querySelectorAll(selector)].find(e => e.textContent.includes(word));
  const color = rgba(getComputedStyle(el, pseudo).color), [front, back] = seen(el, color);
  return `${hex(color)} / ${hex(back)} ${ratio(front, back)}`;
}
function focus() { // 지금 초점을 받은 요소의 고리나 테두리: 기준 3
  const el = document.activeElement, box = el.matches("textarea, input") ? el.closest(".task-composer, .search-field") ?? el : el;
  const style = getComputedStyle(box), ring = style.outlineStyle !== "none";
  const [line, back] = seen(box.parentElement, rgba(ring ? style.outlineColor : style.borderTopColor));
  return `${ring ? "고리" : "테두리"} ${hex(line)} / ${hex(back)} ${ratio(line, back)}`;
}
const later = run => setTimeout(() => console.log(run()), 4000); // 4초 안에 마우스를 올리거나 Tab으로 옮긴다
```

마우스를 올린 상태와 포커스는 `later(() => text(…))`, `later(focus)`를 실행한 뒤 화면의 빈 곳(연결 창은 창 안)을 한 번 누르고 4초 안에 그 상태를 만든다. 포커스는 마우스가 아니라 Tab으로 옮겨야 고리가 보인다. 단계 카드는 Canvas를 누른 뒤 Tab 9번째에 있다.

### 3. 대표 장면과 값

값은 `글자색 / 바탕 대비`다. 기준은 글자 4.5:1, 포커스 3:1이고 예외는 [명세 7.1](../design/ui-spec.md#71-접근성-기준화면)의 비활성 요소와 건너뛴 카드의 머리 글자·이름이다.

| 장면과 여는 법 | 재는 것 | 콘솔 | 값 |
| --- | --- | --- | --- |
| **Home**: `/`을 연다 | 맨 아래 안내 | `text(".home-bottom span", "미리보기")` | #787268 / #faf9f6 4.53 |
|  | 요청 입력의 안내 글자 | `text("#home-task", "", "::placeholder")` | #787268 / #fffefc 4.73 |
|  | 계정 글자 | `text(".avatar")` | #464137 / #cbc6bb 5.95 |
|  | 예시 카드 설명 | `text(".recommend-card p")` | #787268 / #fffefc 4.73 |
|  | 예시 카드 설명, 마우스를 올림 | `later(() => text(".recommend-card p"))` | #68583c / #f8f6f1 6.38 |
|  | 요청 입력 칸의 포커스 | `later(focus)` | 테두리 #81796e / #faf9f6 4.08 |
| **계획**: Home에서 요청을 적고 `시작하기` | 도구줄 `배치 초기화` | `text(".canvas-toolbar .text-button", "배치 초기화")` | #68583c / #f5f3ef 6.21 |
|  | 도구줄 `배치 초기화`, 마우스를 올림 | `later(() => text(".canvas-toolbar .text-button", "배치 초기화"))` | #302d26 / #f5f3ef 12.39 |
|  | 단계 카드의 포커스 | `later(focus)` | 고리 #81796e / #f5f3ef 3.87 |
|  | 연결선의 포커스 | `later(focus)` | 고리 #81796e / #f5f3ef 3.87 |
| **연결 창**: 계획에서 `편집` → `연결 추가` | 선택 칸의 포커스 | `later(focus)` | 테두리 #81796e / #faf9f6 4.08 |
| **실행 전 확인**: 계획에서 `실행` | 판정 글자 | `text(".validation-title strong")` | #5f7350 / #faf9f6 4.92 |
| **실패한 실행**: `실행 승인` 뒤 결과 화면이 열리면 콘솔에서 `sessionStorage.scene = "failed"; location.reload()`, `실행 흐름 보기` | 실행의 「실패」 배지(아이콘 ×) | `text(".workflow-title .status")` | #68583c / #f0e0d7 5.36 |
|  | 오류 상자 제목 | `text(".intervention.error h3")` | #95573a / #f8ede7 4.93 |
|  | 오류 상자 보조 문구 | `text(".intervention.error .subtle")` | #68583c / #f8ede7 5.99 |
|  | 건너뛴 카드의 원인 한 줄 | `text(".graph-step.skipped .step-body p")` | #787268 / #fffefc 4.73 |
|  | 건너뛴 카드의 배지 | `text(".graph-step.skipped .status")` | #68583c / #eee9e1 5.70 |
|  | 건너뛴 카드의 이름(예외) | `text(".graph-step.skipped strong")` | #443d32 / #fffefc 2.37 |
|  | 건너뛴 카드의 머리 글자(예외) | `text(".graph-step.skipped .step-head span")` | #7350a6 / #f7f3fb 1.85 |
| **승인 대기**: `scene`을 `"waiting"`으로 바꾸고 새로 고친 뒤 다시 `실행 흐름 보기` | 「승인 대기」 배지 | `text(".workflow-title .status")` | #68583c / #f0e6cf 5.55 |
|  | 개입 상자 제목 | `text(".intervention h3")` | #68583c / #f6f0e3 6.06 |
| **취소한 실행**: `scene`을 `"cancelled"`로 바꾸고 새로 고친 뒤 다시 `실행 흐름 보기` | 「취소」 배지 | `text(".workflow-title .status")` | #68583c / #f0e0d7 5.36 |
|  | 건너뛴 카드의 원인 한 줄 | `text(".graph-step.skipped .step-body p")` | #787268 / #fffefc 4.73 |
| **실행 중 건너뜀**: `scene`을 `"live"`로 바꾸고 새로 고친 뒤 Workflows에서 `흐름 살펴보기` → `실행` → `실행 승인` | 건너뛴 카드의 원인 한 줄 | `text("[data-status=Skipped] .step-body p")` | #787268 / #fffefc 4.73 |
|  | 건너뛴 카드의 이름(예외) | `text("[data-status=Skipped] strong")` | #443d32 / #fffefc 2.37 |
| **Workflows 목록**: `/workflows`를 연다 | 목록 검색 칸의 포커스 | `later(focus)` | 테두리 #81796e / #faf9f6 4.08 |

색은 투명도를 섞기 전 값이고 대비는 섞은 뒤의 값이라, 건너뛴 카드의 이름과 머리 글자는 적힌 두 색으로 바로 계산한 값보다 낮다.

확인(2026-12-29): `b67ee8b`를 새로 clone한 임시 폴더에서 이 절차를 헤드리스 Chrome 159로 따라 했다(1280×860, macOS arm64, Node 24.24.0, pnpm 10.34.9). 콘솔 입력과 마우스·키보드 조작은 스크립트로 보냈다. 위 값은 그때 나온 것이다. 앞의 「대표 자리」 표의 네 글자와 같고, 배지는 그 표의 범위 안이다.

## 자동 검사

Node 24.24.0 · pnpm 10.34.9 · macOS arm64.

| 명령 | 결과 |
| --- | --- |
| `pnpm test` | 15개 파일, 306개 통과. 새 테스트 `status-icon.test.tsx`는 「실패」의 ×와 다른 배지의 아이콘을 고정한다(바꾸기 전 코드에서는 실패) |
| `pnpm test:typecheck` · `pnpm build` | 통과 |
| `npm --prefix packages/agent-runtime run check` · `test` | 통과 · 470개 통과 |
| `cargo test --locked` · `cargo clippy --locked --all-targets -- -D warnings` | 37개 통과(단위 28, reception IPC 1, workspace IPC 8) · 통과 |

색과 대비는 자동 테스트에 넣지 않았다.

## 테스트로 확인 예정 (macOS·Windows의 실제 앱 창)

- 새 글자색: 배지·꼬리표, Home 안내, 개입·오류 상자, 계정 글자, 실행 전 확인의 두 판정 문구, 안내 상자 안팎의 「편집본 버리기」, 「연결 삭제」·「단계 삭제」의 기본 상태와 마우스를 올린 상태, 문서 표의 줄별 글자, 건너뛴 카드의 원인 한 줄.
- 키보드 포커스: 카드·연결선·검색 칸·연결 창 선택 칸·토스트. 연결선과 화살촉이 구분되는지, 고리가 스크롤 영역 끝에서 잘리는지. 포트는 초점을 받을 수 있는 경로가 있는지.
- OS 기본 표시: 목록 검색과 검색 창의 안내 글자(Chrome 기본색으로는 4.57), 모드 목록과 문서 코드 블록·표의 기본 고리.

## 남은 것

- D29(「확인 필요」로 끝난 최종 검토의 「일부 입력」)는 표시 코드가 PR #167에만 있어 이 변경에 없다.
- 추후 결정 사항: 아이콘만 있는 버튼의 대비 기준을 둘지(앱 창 확인 뒤 총괄).
