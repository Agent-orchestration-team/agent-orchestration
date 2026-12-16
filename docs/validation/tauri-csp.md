# Tauri WebView 콘텐츠 보안 정책(CSP) 검증

2026-12-16 · KAN-7 · 브랜치 `chore/KAN-7-tauri-csp` · 기준 `develop` `f1ff4bb`.

`apps/desktop/src-tauri/tauri.conf.json`의 `app.security.csp`가 `null`(정책 없음)이던 것을 명시 정책으로 바꿨다.

## 정책

| 지시어 | `csp`(빌드본) | `devCsp`(`pnpm tauri dev`) |
| --- | --- | --- |
| `default-src` | `'self'` | `'self'` |
| `script-src` | `'self'` | `'self'` |
| `style-src` | `'self'` | `'self' 'unsafe-inline'` (Vite가 CSS를 `<style>`로 주입) |
| `img-src` | `'self' data:` (파비콘이 `data:` SVG) | 같음 |
| `font-src` | `'self'` | 같음 |
| `connect-src` | `ipc: http://ipc.localhost` (Tauri IPC) | 같음 + `ws://localhost:1420` (Vite HMR) |
| `object-src`, `base-uri`, `form-action`, `frame-src` | `'none'` | 같음 |

- `dangerousDisableAssetCspModification: ["style-src"]`: Tauri가 `style-src`에 nonce를 붙이면 브라우저가 `'unsafe-inline'`을 무시해 개발 모드의 Vite 스타일이 막힌다. 그래서 `style-src`만 Tauri의 nonce 추가를 끈다. 빌드본의 `style-src`는 `'self'`뿐이라 더 느슨해지지 않는다. `script-src`는 Tauri가 붙이는 nonce·hash를 그대로 쓴다.
- 인라인 스타일 허용(`'unsafe-inline'`)은 빌드본에 두지 않았다. React와 React Flow의 `style` 속성은 CSSOM(`element.style`)으로 적용되어 CSP의 대상이 아니다. 빌드 결과물에는 런타임 `<style>` 주입, `insertRule`, `eval`, `new Function`이 없다(`dist/assets/*.js` 검색).
- 화면은 외부 출처를 쓰지 않는다. CSS의 `url()`·외부 주소·`fetch`·`asset:` 프로토콜이 없고, Markdown 이미지는 자동으로 불러오지 않는다(`MarkdownContent.tsx`).

## 환경

macOS 27.3 arm64 · Node 26.15 · pnpm 10.34.9(`npx pnpm@10.34.9`) · Rust 1.99.1 · Google Chrome(헤드리스, puppeteer-core 24).

## 결과

| 확인 | 결과 |
| --- | --- |
| `pnpm test` / `pnpm test:typecheck` / `pnpm build` | 190개 통과 / 통과 / 통과 |
| `cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml --lib --test workspace_ipc` | 단위 16개, Workspace IPC 2개 통과(`tauri.conf.json`이 `generate_context!`로 함께 검사됨) |
| 빌드본 + 운영 `csp` 헤더, Chrome 헤드리스(브라우저 미리보기) | Home → 요청 입력 → 계획 생성(Demo 고정 예시) → Workflow 그래프(노드 7개, 노드 위치 `transform` 적용) → 실행 확인 창 → 실행 승인 → 결과 Markdown 표시까지 `securitypolicyviolation` 0건, 콘솔 오류 0건. 스크린샷으로 스타일 적용 확인 |
| 같은 검사의 음성 대조(`style-src 'none'`) | 위반 1건 검출(`style-src-elem`, CSS 파일 차단). 검사가 위반을 잡는 것을 확인 |
| `pnpm tauri build --debug --no-bundle` 후 실제 창 실행(데이터 폴더는 임시 폴더로 격리) | 운영 `csp`가 적용된 창에서 Home 화면이 디자인대로 그려지는 것을 창 캡처로 확인 |

## 확인하지 못한 것

- **실제 Tauri 창에서의 전체 흐름(미실행):** 창에서 계획 생성 → 그래프 → 실행 → 결과까지 클릭해 보지 않았고, WKWebView 콘솔(CSP 위반 메시지)도 읽지 않았다. 헤드리스 검사는 Tauri가 붙이는 nonce와 IPC(`ipc:`)를 포함하지 않는다. 총괄의 macOS 실기 검수에서 Web Inspector 콘솔을 열고 확인해야 한다.
- **`pnpm tauri dev`(미실행):** 포트 1420을 다른 개발 서버가 쓰고 있어 띄우지 않았다. `devCsp`(Vite HMR 웹소켓, 인라인 스타일, React Refresh 인라인 스크립트의 hash)가 동작하는지는 확인하지 못했다.
- Windows(`http://tauri.localhost`, WebView2)와 Linux(WebKitGTK)에서는 확인하지 않았다.
