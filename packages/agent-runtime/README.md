# Agent Runtime

Agent Workspace의 Node.js 실행 모듈입니다. 업무 요청을 Workflow 계획으로 만들고, 사용자가 승인한 계획을 실행한 뒤 Markdown과 실행 기록을 저장합니다. 데스크톱은 Rust를 거쳐 `src/task/desktop-cli.ts`를 호출합니다.

## 실행과 검증

Node.js 24 환경에서 저장소 루트 기준으로 실행합니다.

```sh
npm --prefix packages/agent-runtime ci --ignore-scripts
npm --prefix packages/agent-runtime run check
npm --prefix packages/agent-runtime test
npm --prefix packages/agent-runtime run generate:demo
```

- `src/`에는 계획 생성·검증, 단계별 실행, Provider 연동, CLI와 IPC가 있습니다.
- `registry/tools.json`은 도구의 등록 항목(도구·동작·능력·기본 위험도)입니다. 등록은 실행할 수 있다는 뜻이 아니며, 지금 실행하는 도구는 `text_stats` 하나입니다.
- `schemas/`는 생성 응답의 JSON Schema입니다. `examples/`와 `workflows/`는 데모 및 검증에 사용하는 예제입니다.
- `tests/`에는 Provider 모의 응답, 실행·저장 계약, CLI 검증이 있습니다.
- 데스크톱 앱의 실행 기록은 OS 앱 데이터 폴더의 `desktop-tasks/`에 저장됩니다(앱이 `AGENT_DESKTOP_TASKS_DIR`로 위치를 넘김). CLI만 단독으로 실행하면 `.local/desktop-tasks/`를 씁니다. `.env.example`은 설정 양식입니다.

세부 문서는 [Workflow 생성](docs/workflow-generator.md), [생성한 계획 실행](docs/generated-execution.md), [Structured Output 틀](docs/structured-output.md), [실행 단계 Context Builder](docs/step-context.md), [최종 결과 고르기](docs/final-output.md), [FactChat 설정](docs/factchat.md), [Runtime IPC](docs/ipc-contract.md)를 참고하세요. 이전 배포 방식과 기능 변경은 [Runtime 개발 이력](docs/history.md)에 있습니다.
