# Windows Runtime 동적 import 회귀 검증

2026-12-22 · [KAN-68 / #129](https://github.com/Agent-orchestration-team/agent-orchestration/issues/129) · Windows, Node.js 24.22.3

## 원인과 변경

테스트에서 화면의 `validateRun`을 가져올 때 파일 URL을 Windows 절대 경로로 변환한 뒤 `import()`에 넘겼다. Node.js가 드라이브 문자 `c:`를 URL 스킴으로 해석해 `ERR_UNSUPPORTED_ESM_URL_SCHEME`이 발생했다.

`packages/agent-runtime/tests/`의 네 파일에서 `screenRun`에 `new URL('../../../apps/desktop/src/domain/run.ts', import.meta.url).href`를 사용했다. 자식 프로세스의 작업 디렉터리에는 여전히 파일 경로를 사용한다. 제품 코드와 테스트 목록, 단언은 그대로 유지했다.

## 재현과 결과

기준 커밋 `8b6e3a49765645514792b3ae576aa72070541a16`에서 의존성을 복원하고, 같은 Windows 환경에서 수정 전후 전체 테스트를 비교했다.

```powershell
npm.cmd --prefix packages/agent-runtime ci --ignore-scripts
npm.cmd --prefix packages/agent-runtime run check
npm.cmd --prefix packages/agent-runtime test
```

| 검사 대상 | 통과 | 실패 | 건너뜀 |
| --- | ---: | ---: | ---: |
| 수정 전 | 376 | 9 | 1 |
| 수정 후 | 385 | 0 | 1 |
| 수정 후 독립 재검증 | 385 | 0 | 1 |

기존 실패는 `resume-from.test.ts` 1건, `resume-partial.test.ts` 1건, `sidecar-task.test.ts` 4건, `task-resume.test.ts` 3건이었다. 모두 통과했고 Runtime 타입 검사도 통과했다. `cancellation.test.ts`의 CLI Ctrl+C 테스트는 자식 프로세스에 SIGINT를 보내는 사례로, 기존 `process.platform === 'win32'` 제외 조건을 유지했다.

## 공통 검사

프런트엔드 테스트 209건, 타입 검사, 빌드와 Rust Clippy 및 check가 통과했다. Windows Rust 라이브러리 테스트는 실행 파일 시작 시 `0xc0000139`로 종료돼 단위 테스트 결과가 없고 후속 IPC 검사도 실행되지 않았다. [KAN-69 / #130](https://github.com/Agent-orchestration-team/agent-orchestration/issues/130)에서 별도로 추적한다.
