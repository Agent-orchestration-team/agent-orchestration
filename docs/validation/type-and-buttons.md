# 글자 크기와 버튼 종류 검증 (KAN-89)

2026-12-29 · 기준 `f7218c0`(묶음 브랜치 `feat/KAN-88-ui-layout`) · 화면 기준은 UI 명세 2.1, 7.1.

## 실제 / 고정 예시 / 미확인

| 구분 | 내용 |
| --- | --- |
| 고정 예시 | 브라우저 미리보기에 시험용 계획·실행 기록을 넣고 창 모양을 흉내 내어 쟀다. 엔진은 headless Chromium 161과 WebKit 27.2(Playwright). 넣는 코드와 재는 코드는 저장소 밖에 두었다 |
| 테스트로 확인 예정(묶음의 앱 창 확인) | 실제 Tauri 창(macOS·Windows). 이번에는 앱 창을 띄우지 않았다 |

## 글자 크기

`styles.css`의 글자 크기는 22가지였다. 화면 규칙은 이제 `:root`의 변수만 쓴다. 숫자로 남은 곳은 사이드바(KAN-90)와 흐름도 카드 안(KAN-91)이다.

| 변수 | 값 |
| --- | --- |
| `--font-size-title` / `--font-size-heading` / `--font-size-item` / `--font-size-body` / `--font-size-caption` | 20 / 16 / 14 / 13 / 12px |
| `--font-size-home-title` / `--font-size-home-input` / `--font-size-document-title` | 28 / 16 / 22px (예외) |

## 잰 결과

장면 39개(Home, Workflows, 미리보기, 편집, 실행 중, 실행 흐름, 승인 대기, 실행 결과, Runs, Artifacts, Settings, 검색 창, 확인 창과 그 변형)를 960×600(사이드바 접음·펼침)과 1440×900에서 쟀다. 사이드바와 흐름도 카드 안은 빼고 셌다.

| 항목 | 고친 뒤(Chromium·WebKit 같음) |
| --- | --- |
| 화면에 그려진 글자 크기 | 12, 13, 14, 16, 20, 22, 28px만. 12px보다 작은 글자 0 |
| 버튼 높이 | `.button` 32px, 글자 버튼과 탭 28px, 아이콘 버튼 28×28, 배지·꼬리표 22px |
| 상자 밖으로 나간 글자, 잘린 버튼, 화면 밖 버튼 | 0 |
| 겹친 글자 | 모드 목록이 떠서 아래 화면을 덮는 것뿐(정상) |
| 줄보다 짧은 단어가 중간에서 끊긴 곳 | 0. 긴 주소처럼 한 줄보다 긴 단어만 끊긴다(Chromium, 긴 글자 데이터로 따로 확인) |
| 먹색 버튼이 둘인 화면 | 0 |
| `title`이나 접근 이름이 없는 아이콘 버튼 | 0 |
| 흐름도 카드의 높이와 폭 | 고치기 전과 같음 |
| 대비가 4.5:1보다 낮은 글자(Chromium, 1440×900, 비활성 버튼 제외) | 빈 화면의 장식 기호(◇) 하나. 고치기 전과 같음 |

말줄임이 되는 것: Workflow 바의 제목(전부터 있던 최대 폭), 최소 창의 Artifacts 머리 제목, 긴 첨부 파일 이름.

## 가운뎃점

`·`가 줄 맨 앞에 오는 것은 CSS로 막을 수 없었다(`line-break: strict`와 `lang`을 바꿔도 같음). Chromium은 " · "와 "시장성·개발" 모두에서, WebKit은 " · "에서 `·` 앞의 줄을 바꾼다. 그래서 표시할 때만 `·`를 앞 글자에 붙이는 `keepDots()`(`components/keepDots.ts`)를 두고, 실제로 두 줄이 되는 자리(목록과 머리의 제목, 검색 결과, 승인 요청의 자료 줄, 확인 창의 요청)에 썼다. 창 폭 960~1440px과 패널 폭을 함께 바꾸며 훑어 줄 앞에 온 `·`는 0이다(Chromium).

`keepDots()`를 쓰지 않은 본문과 결과 문서는 Windows 창에서 `·`가 줄 앞에 올 수 있다. 복사하는 글자에 보이지 않는 글자가 섞이므로 원문에는 넣지 않았다.

## 자동 검사

`pnpm test:typecheck`, `pnpm test`(파일 19개, 테스트 404개), `pnpm build` 통과. Node 24.24.0, macOS.

## 전후 그림 (왼쪽 전, 오른쪽 후)

![최소 창의 Home](kan-89/home-960.png)
![최소 창의 Workflows](kan-89/workflows-960.png)
![최소 창의 편집](kan-89/edit-960.png)
![최소 창의 승인 대기](kan-89/flow-waiting-bottom-960.png)
![최소 창의 실행 결과](kan-89/result-960.png)
![최소 창의 Artifacts](kan-89/artifacts-960.png)
![1440×900의 실행 결과](kan-89/result-1440.png)
![1440×900의 Settings](kan-89/settings-1440.png)
