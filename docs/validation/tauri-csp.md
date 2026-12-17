# Tauri WebView 콘텐츠 보안 정책(CSP) 검증

KAN-7 · 브랜치 `chore/KAN-7-tauri-csp`.

- 1차(2026-12-16): 기준 `develop` `891fdef`. 처음에 `f1ff4bb`로 적었으나 그것은 `main`이었다.
- 2차(2026-12-17): 기준 `develop` `ba63258`.

`apps/desktop/src-tauri/tauri.conf.json`의 `app.security.csp`가 `null`(정책 없음)이던 것을 아래 정책으로 바꿨다. 2차에서 `devCsp`와 `dangerousDisableAssetCspModification`을 지웠다. 이제 `app.security`에는 `csp`만 있다.

## 정책(`csp`, 빌드본에 적용)

| 지시어 | 값 | 이유 |
| --- | --- | --- |
| `default-src` | `'self'` | 앱 자산만 허용 |
| `script-src` | `'self'` | 번들 JS만 허용. 인라인 스크립트가 있으면 Tauri가 빌드할 때 해시를 붙인다 |
| `style-src` | `'self'` | 번들 CSS만 허용. 인라인 `<style>`은 허용하지 않는다 |
| `img-src` | `'self' data:` | 파비콘이 `data:` SVG다 |
| `font-src` | `'self'` | 외부 글꼴 없음 |
| `connect-src` | `ipc: http://ipc.localhost` | Tauri IPC. macOS·Linux는 `ipc://localhost`, Windows는 `http://ipc.localhost`를 쓴다(`useHttpsScheme` 기본값 `false` 기준) |
| `object-src`, `base-uri`, `form-action`, `frame-src` | `'none'` | 쓰지 않음 |

- React와 React Flow의 `style` 속성은 CSSOM(`element.style`)으로 적용되므로 CSP의 대상이 아니다.
- 빌드 결과물 `dist/index.html`에는 인라인 `<script>`·`<style>`이 없다. 앱 소스(`apps/desktop/src/`)에도 런타임 `<style>` 주입, `insertRule`, `eval`, `new Function`, `fetch`가 없다.
- 번들에는 Vite의 `modulepreload` 폴리필이 들어 있다. 이 폴리필은 `modulepreload`를 지원하지 않는 엔진에서만 `fetch`를 쓴다. WKWebView와 WebView2는 이를 지원하므로 쓰이지 않는다.
- 화면은 외부 출처를 쓰지 않는다. CSS의 `url()`·외부 주소·`asset:` 프로토콜이 없고, Markdown 이미지는 자동으로 불러오지 않는다(`MarkdownContent.tsx`).

## 지운 설정(2차)

- **`devCsp`:** 데스크톱의 `pnpm tauri dev`는 창이 `build.devUrl`(`http://localhost:1420`, Vite)을 직접 연다. Tauri 2.12.3은 데스크톱 개발 서버를 프록시하지 않는다(모바일만 프록시). 그래서 `devCsp`는 개발 창에 적용되지 않는다. 실제로 Vite 응답에는 CSP 헤더도 메타 태그도 없었다(아래 결과). 적용되지 않는 설정이 정책이 있는 것처럼 보이게 해서 지웠다. 개발 모드는 정책 없이 기존 동작을 유지한다(매니저 결정, 2026-12-17).
- **`dangerousDisableAssetCspModification: ["style-src"]`:** Tauri는 빌드할 때 정적 HTML 안의 인라인 `<style>`에만 `style-src` 해시·nonce를 붙이고, `.css` 파일은 건드리지 않는다. 이 앱의 HTML에는 `<style>`이 없으므로 이 설정은 빌드본에도 개발 모드에도 필요 없다. 남겨 두면 나중에 인라인 `<style>`을 추가할 때 Tauri의 자동 보호만 꺼진다. 1차 문서의 "개발 모드의 Vite 스타일이 막힌다"는 설명은 위 `devCsp` 사실과 맞지 않아 함께 지웠다.

## 실제 창 검증(macOS)

### PR 댓글의 macOS 검증(2026-12-16)

- **기준:** PR 헤드 `89eda0c` + `develop` `ba63258`. 이때는 `devCsp`·`dangerousDisableAssetCspModification`이 아직 있었다.
- **환경:** macOS 27.3 arm64, Node 24.24.0, Rust 1.99.1.

| 확인 | 결과 |
| --- | --- |
| `pnpm tauri build --debug --no-bundle --ci` 빌드본, 실제 WKWebView | Demo 계획 생성 → 노드 7개·연결 8개 그래프 → 실행 승인 → 5/5 단계 완료 → `answer.md` 표시, 격리한 데이터 폴더에 저장 |
| 같은 정책에 관찰 코드만 더한 진단 빌드 | 정상 흐름에서 CSP 위반 0건, IPC 폴백 경고 0건, JS 오류 0건. 시험용 인라인 스타일을 넣으면 차단되고 `style-src-elem` 위반 1건 |
| `pnpm tauri dev --no-watch`, 실제 창 | Demo 실행과 Markdown 저장 통과. CSS를 바꿨다 되돌리면 창을 새로 열지 않고 반영됨(Vite HMR) |
| Vite HTML 응답 | `Content-Security-Policy` 헤더와 CSP 메타 태그 모두 없음 → 개발 창에는 `devCsp`가 적용되지 않음 |

### 2차 재확인(2026-12-17, 두 설정을 지운 뒤)

- **기준:** `develop` `ba63258`을 병합한 브랜치에서 두 설정을 지운 상태.
- **환경:** macOS 27.3 arm64, Node 26.15.0, pnpm 10.34.9(`npx pnpm@10.34.9`), Rust 1.99.1.
- **방법:** 창 조작은 접근성 API(Orca computer use)로 했다. 데이터 폴더는 `AGENT_WORKSPACE_DATA_DIR`로 실행마다 새 임시 폴더를 썼다.
- **진단 빌드:** `index.html`에 외부 파일 `diag.js`를 임시로 넣었다. 이 파일이 `securitypolicyviolation` 이벤트, IPC 폴백 경고(`IPC custom protocol failed`), `console.warn`/`console.error`, `error`/`unhandledrejection`을 세어 화면 구석에 표시했다. 확인 후 지웠고 커밋하지 않았다.

| 확인 | 결과 |
| --- | --- |
| `pnpm tauri build --debug --no-bundle --ci` 빌드본, 실제 WKWebView | Home → 요청 예시 → 계획 생성(Demo) → Workflow 그래프(7단계·8개 연결, 스타일 정상) → 실행 → 실행 전 확인 창 → 실행 승인 → 5/5 단계 완료 → `answer.md` Markdown 표시. 데이터 폴더에 `plan.md`·`runs/<run>/answer.md` 저장. 창 캡처로 화면 확인 |
| 같은 정책의 진단 빌드, 같은 흐름 | Home, 그래프, 결과 화면 각각에서 CSP 위반 0건, IPC 폴백 경고 0건, JS 오류 0건, 경고 0건 |
| 진단 빌드 음성 대조(실행 후 인라인 `<style>` 추가) | 차단됨. `style-src-elem` 위반 1건(`inline`). 관찰 코드가 위반을 잡는 것을 확인 |
| `pnpm tauri dev --no-watch`, 실제 창 | 창이 뜨고 Demo 계획 생성 → 실행 승인 → 5/5 단계 완료 → `answer.md` 표시·저장 통과 |
| 개발 모드 Vite 응답(`curl http://localhost:1420/`) | CSP 헤더·메타 태그 없음(개발 모드는 정책 없음) |

시작할 때 포트 1420은 비어 있었다. 확인 후 이 검증에서 띄운 앱과 Vite만 종료했다.

### 브라우저 미리보기 검사(1차)

Chrome 헤드리스(puppeteer-core 24)로 `dist/`를 운영 `csp` 헤더와 함께 띄우고 전체 흐름을 돌렸다. 위반 0건, 콘솔 오류 0건이었다. 음성 대조로 `style-src 'none'`을 주면 위반 1건이 나왔다. 이 검사는 Tauri의 `tauri://` 응답·IPC·WKWebView를 포함하지 않는다. 위 실제 창 검증으로 대체되었고 참고로만 남긴다.

## 자동 검사(2차)

| 명령 | 결과 |
| --- | --- |
| `pnpm test` / `pnpm test:typecheck` / `pnpm build` | 203개 통과 / 통과 / 통과 |
| `cargo test --locked`(`apps/desktop/src-tauri`) | 단위 19개, Reception IPC 1개, Workspace IPC 2개 통과. `tauri.conf.json`은 `generate_context!`로 함께 검사된다 |
| `cargo clippy --locked --all-targets -- -D warnings` | 통과 |

## 확인하지 못한 것

- **Windows(WebView2)와 Linux(WebKitGTK) 실제 창: 미실행.** 이 컴퓨터는 macOS다. Windows는 IPC 주소(`http://ipc.localhost`)와 앱 출처(`http://tauri.localhost`)가 달라 별도 실기 확인이 필요하다.
- **Web Inspector 콘솔을 직접 열어 읽는 것: 미실행.** 대신 위 진단 빌드가 같은 이벤트와 콘솔 호출을 화면에 세어 보여 주는 방식으로 확인했다. 관찰 코드가 실행되기 전에 생긴 메시지는 세지 못한다. 관찰 코드는 `<head>`에서 앱 번들보다 먼저 실행된다.
- **개발 모드 CSP: 해당 없음.** 개발 모드에는 정책을 적용하지 않기로 했다.
