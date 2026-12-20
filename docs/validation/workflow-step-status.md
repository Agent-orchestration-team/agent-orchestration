# Workflow 실행 중 단계 상태 표시 검증

KAN-25 · [#62](https://github.com/Agent-orchestration-team/agent-orchestration/issues/62) · 2026-12-21 KST

Windows에서 develop 기준 f3c94c1에 이번 변경을 적용하고 Node 24.22.1, pnpm 10.34.9, Chrome 159.0.8154.108로 확인했다. 브라우저 미리보기에서 고정 예시 이벤트를 사용했다. Tauri에서 실제 단계 이벤트를 받는 기능은 KAN-20 이후 연동 대상이다.

## 브라우저에서 확인하는 방법

1. 브라우저 미리보기에서 Demo 계획을 열고 Workflow 실행을 승인한다.
2. Canvas에서 실행 중인 카드와 그 카드로 들어오는 연결선을 확인한다. Steps로 바꾸고 Preview와 단계 이름 및 배지를 비교한다.
3. 두 번째 작업 단계가 실행 중일 때 완료 비율은 1/5(20%)이고 현재 위치는 2/5다. Input과 Output은 분모에서 제외한다. 실행이 끝나면 기존 결과 화면으로 이동한다.

같은 고정 예시를 한국어 1600×1000 화면에서 비교했다.

| 변경 전 | 변경 후 |
| --- | --- |
| ![변경 전 실행 중 그래프](kan-25/before-running.png) | ![단계 배지와 현재 위치가 표시된 그래프](kan-25/after-running.png) |

[실행 중 Steps 목록](kan-25/after-steps.png)

## 확인 결과

- AC1–3. 대기·실행 중·완료·확인 필요·실패·건너뜀·취소됨을 아이콘과 한글로 구분한다. 현재 실행 단계로 들어오는 선만 움직인다.
- AC4–5. Canvas, Steps와 Preview에 같은 진행 정보가 표시된다. 완료 수와 현재 위치를 구분하고 진행 막대에 접근 가능한 이름을 제공한다.
- AC6. 합성 이벤트로 선행 실패·취소·원인 미상에 따른 건너뜀 문구, 수정 1/2·2/2와 재검토를 검사했다. 재검토 중에도 Output이 대기 상태이고 총 작업 수가 유지되는지 확인했다.
- AC7–8. 다른 실행과 잘못된 순번의 이벤트 처리, 실행 종료 후 상태 정리, 키보드 실행, Steps 전환 및 결과 화면 이동을 확인했다. 모의 Tauri 호출에서 예시 이벤트가 발생하지 않음을 검사했다.
- AC9. 브라우저의 어두운 색상 설정과 동작 줄이기를 함께 적용했을 때 활성 애니메이션은 0개였다. 별도 테마를 추가하지 않았다.

## 검사 결과와 한계

| 검사 | 결과 |
| --- | --- |
| 프런트엔드 타입 검사, 테스트, 빌드 | 통과. 11개 파일에서 222건 통과 |
| Runtime | check 통과. 테스트 376건 통과, 9건 실패, 1건 건너뜀. Windows 동적 import 오류 ERR_UNSUPPORTED_ESM_URL_SCHEME ([KAN-68 #129](https://github.com/Agent-orchestration-team/agent-orchestration/issues/129)) |
| Rust | Clippy와 check 통과. 라이브러리 테스트 실행 파일이 0xc0000139로 시작하지 못해 후속 IPC 검사 미실행 ([KAN-69 #130](https://github.com/Agent-orchestration-team/agent-orchestration/issues/130)) |

기존 Windows 실패 두 건은 이번 PR 등록에만 예외로 처리했다. 실제 IPC 이벤트, Tauri 창 실기, Live 모델 호출 및 이어하기 전용 상태는 검증 범위에서 제외했다.
