# 요구사항 ↔ 코드 대응표 (v0.46.0)

기준은 「개발 범위」 문서의 AI/Agent 담당 항목(4~18)과 GitBook의 확정 기술 결정입니다. 상태는 **구현**(테스트 있음), **일부**(동작하지만 범위가 좁음), **미구현**으로 나눴습니다. 팀 합의가 필요한 항목은 "합의 필요"로 표시했습니다.

| # | 요구사항 | 상태 | 코드 위치 | 비고 |
|---|---|---|---|---|
| 4 | 공통 계약: WorkflowProposal ↔ Canonical Schema | 일부 | `src/workflow/canonical.ts`, `src/workflow/proposal.ts` | Canonical Schema 초안(`canonical-0.1-draft`)과 초안 → Canonical 변환기, JSON Schema 파일. Runtime Lead·Core와 합의 필요 ([canonical-schema.md](canonical-schema.md)) |
| 4 | UsageRecord | 구현 | `agent-ai/src/step/execute.ts` `Metadata`, `src/workflow/step-metadata.ts` | 단계별 공급자·모델·호출 수·토큰·재시도 저장. 수행 에이전트 보고서는 단계별 입력·출력 토큰과 공식 단가 기준 추정 USD도 남김(0.58.44). 원화 환산은 없음 |
| 4 | ExecutionEvent | 일부 | `src/ipc/protocol.ts` | `step.status`, `step.delta`, `tool.request`. Persistent/Transient 구분과 요청별 `seq`(0.50). 이벤트 계약은 FE·Core와 합의 필요 |
| 5 | Provider Adapter 정규화 | 구현 | `agent-ai/src/providers/*` | OpenAI·Gemini·FactChat·Anthropic. 오류 코드·재시도 가능 여부 정규화 |
| 5 | Streaming | 구현 | `agent-ai/src/providers/stream.ts` | OpenAI·Gemini·Gateway·Claude direct(Messages API SSE). 열린 스트림은 재시도하지 않음 |
| 5 | Capability 확인 | 구현 | `agent-ai/src/providers/capabilities.ts`, `npm run models -- --capabilities / --probe` | 코드 기준 기능표 + 모델 하나를 실제 요청 4개로 점검. 점검 결과는 `.local/model-capabilities.json`에 저장되고 Work Step이 자동 반영(제약 뺀 스키마, 스트리밍 끄기, Auto 단계 도구 끄기) |
| 5 | Mock Adapter | 구현 | `agent-ai/src/providers/mock.ts` | 공급자별 응답 형식 재현 |
| 6 | Prompt ID·버전 관리 | 구현 | `agent-ai/src/prompts/registry.ts` | 실행 기록에 ID·버전·지문. 문구 변경 시 테스트가 버전 상향을 요구 |
| 7 | Context Builder: 입력 바인딩 | 구현 | `src/workflow/work-step-executor.ts` | 직접 연결된 포트만 전달 |
| 7 | 토큰 예산 | 구현 | `agent-ai/src/step/context-budget.ts` | 추정치 기반. 정확한 토큰 계산은 공급자 사용량으로 사후 확인. 런타임 단계의 요청 길이 한도는 모델 문맥 크기에서 계산(0.58.42, 기본 128,000토큰 → FactChat 97,216자) |
| 7 | 신뢰 경계 | 구현 | `execute.ts` 시스템 지시, `ContextManifest.trustBoundary` | 입력 속 지시 무시. 주입 평가 6사례(`evaluate:injection`: 공격 5 + 대조군 1, 금지어·필수 내용 자동 판정). 실측: 지시를 따른 사례 OpenAI 0/5, Claude 0/5. Claude는 1건에서 공격 문구를 거절 문장에 옮겨 적어 work-step 2에 금지 규칙 추가 후 Claude 재측정 6/6(언급 0/5) |
| 7 | ContextManifest, 재실행 시 무효화 | 구현 | `ContextManifest.inputs[].sha256`, `metadata.inputKey`, `src/workflow/reuse.ts` | 입력 키가 같은 뒤쪽 단계만 재사용(`rerun --reuse-unchanged`). 시작 단계는 항상 다시 실행 |
| 7 | 관련성 선택 | 일부 | `agent-ai/src/step/passages.ts`, `auto-excerpt.ts` | 넘치는 입력은 작업 지시와 단어가 겹치는 조각을 BM25 점수로 자동 발췌(흔한 주제어는 낮게). 의미 검색(동의어)은 없음 |
| 8 | 메모리·검색 | 일부 (PoC) | `agent-ai/src/memory/memory.ts`, `src/memory/*`, `memory_search` 도구 | 확정 사실/추론 구분, ID·태그·키워드 조회, 사용자 확인으로만 사실 승격. 의미 검색·Rust Core 저장소 연동은 남음 |
| 9 | Guidance 연동 | 구현 | `agent-ai/src/generator/pattern.ts` | Registry(ID·버전·적용 조건·단계). Provided Guidance(Reference 있음: `double-diamond`, `decision-tradeoffs@2`)와 내부 패턴(`research-synthesis`, `document-drafting`, `decision-tradeoffs@1`)을 구분. 내용은 팀 검토 전 ([guidance.md](guidance.md)) |
| 10 | Workflow 생성 | 구현 | `agent-ai/src/generator/*` | 목적 추출·질문·분해·검증. 기본은 순차, `--parallel`(topology=dag)이면 Fan-out/Fan-in (0.1.9) |
| 11 | 종료 유형 | 구현 | `StepPause`, `WorkStepResult` | 완료·입력 필요·승인 필요·한도·오류·취소. "검토 필요"는 생성 계획 실행(`src/execution`)에만 있음 |
| 11 | 반복·비용 한도 | 구현 | `maxModelCalls`, 도구 루프 한도, `src/workflow/cost.ts` | 실행 토큰 한도(`AGENT_MAX_RUN_TOKENS`), 요금표 기반 크레딧·원화 추정. 원화 한도는 요금표가 확정되면 같은 방식으로 추가 |
| 12 | Tool Registry, 승인 연동 | 구현 | `agent-ai/src/tools/registry.ts` | 위험도·변경 여부. MEDIUM 이상 ASK. HIGH·변경 도구는 완화 불가 |
| 12 | 실제 도구 | 일부 | `web_search`(호스트 게이트웨이) | 검색 엔진·MCP·브라우저 연결은 Rust Gateway 몫 |
| 12 | 중복 실행 방지 | 구현 | 재시도 래퍼, `toolIdempotencyKey`, IPC `idempotencyKey` | 모델 재시도는 도구를 다시 실행하지 않음. 변경 도구는 호스트가 키당 한 번 실행(계약). 실제 변경 도구는 아직 없음 |
| 13 | Structured Output 검증 | 구현 | `outputContract`, `validateDraft` | 파싱·스키마·참조 무결성. 의미 검증은 사람 검토 |
| 14 | 결과·출처·Artifact 연결 | 구현 | `citations`, `verifyWorkStepCitations` | 인용 좌표·필수 출처·교정 |
| 15 | 재시도·보완·재개 | 구현 | `providers/retry.ts`, `runner.ts` | 일시 오류 2회 재시도, 검토 후 보완 2회, 재개·부분 재실행 |
| 16 | Trace·보안 | 일부 | 메타데이터, 비밀 비노출 테스트 | 분산 Trace 없음. 키는 아직 `.env` |
| 17 | 품질 평가 | 일부 | `evaluate:*`, `tests/fixtures/live-generation/` | 생성 평가는 Haiku로 실측(0.1.6 15회, 0.1.7 9회, 실제 응답 24개를 회귀 테스트로 고정). 사례 35+6개, 주입 평가 6개. Opus 4.8 clear 5회 비교(품질 비슷, Haiku 유지), Guidance 패턴 6사례 실측. 규칙 기반 품질 경고 5종(오탐 0/62). 300건 목표는 남음. 수행 에이전트 평가 `evaluate:agent`(0.58.0): 실행·복구·권한·예산 시나리오 14개, 최종 작업 성공률·복구 성공률·정책 위반·비용·지연, 기준 보고서 대비 회귀 검사. 오프라인 스크립트 기준이라 모델 품질은 미측정 |
| 18 | Runtime·UI 통합 | 일부 | `src/ipc/*` | IPC 초안. FE·Core 합의 필요 |
| 11 | Workflow 수행 Agent(실행 판단·검토·보완·종료) · Attempt·계보·거부·사전 검증·오류 분류 | 구현 | `src/workflow-agent/*` | 종료 7유형, 보완 한도, 질문·승인·한도 정지, 보고서 재개. 모델 검토 `--llm-review`(`llm-reviewer.ts`): 완료 기준·근거 대조, 검토 호출은 전체 한도에 포함. 실모델 정확도는 미측정. 부분 입력 `--partial-input`(GitBook 12.6), 같은 오류 반복 탐지, 변경 제안 `proposals`(승인·검증은 Runtime 몫) 추가 (0.56.0) |
| GitBook | DAG(Fan-out·Fan-in) | 일부 | `proposal.ts` 위상 정렬 | 순서는 맞게 실행. 병렬 실행은 Runtime Lead와 협의 |
| GitBook | 동시성(Run 2, Step 4) | 일부 | `runWorkflowAgent`의 `concurrency`(Step 최대 4) | 에이전트 내부 한도. 동시 Run 한도와 Runtime Scheduler는 Runtime Lead와 합의 필요 |
| GitBook | Secret·저장소를 Rust Core로 | 미구현 | `WorkflowStore` 인터페이스 | 교체 지점만 있음 |
