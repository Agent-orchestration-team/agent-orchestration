# 프로젝트 메모리 (PoC, v0.47)

요구사항 8번(메모리·검색)의 PoC입니다. 프로젝트에서 알게 된 내용을 **확정 사실**과 **추론**으로 나눠 저장하고, ID·태그·키워드로 찾습니다.

## 두 종류의 항목

| 종류 | 들어오는 길 | 규칙 |
|---|---|---|
| 확정 사실 (`fact`) | 사용자가 직접 입력, 문서 인용(문서 이름 + 원문 인용), 사용자가 확인한 추론 | 신뢰도 없음 |
| 추론 (`inference`) | 실행 결과(`from-run`), 다른 항목에서 이끌어낸 판단 | 신뢰도(low/medium/high) 필수. 실행 출처나 근거 항목(`basis`)이 있어야 함 |

- 실행 결과는 사용자가 `confirm`하기 전까지 항상 추론입니다. 모델이 스스로 사실로 올릴 수 없습니다.
- 지우지 않습니다. 틀린 항목은 `retract`(철회), 낡은 항목은 `supersede`(대체)하고, 기록은 남습니다.
- 확인한 추론은 원래 출처와 근거를 그대로 기록에 남깁니다.

## 찾기

- query가 항목 ID와 똑같으면 그 항목이 먼저 나옵니다.
- 태그는 지정한 태그를 모두 가진 항목만 남깁니다.
- 키워드는 태그 일치 2점, 본문 일치 1점으로 순위를 매기고, 같은 점수면 사실이 추론보다, 새 항목이 오래된 항목보다 앞입니다.
- 한국어 조사: 3글자 이상 한글 단어는 마지막 글자를 뺀 형태로도 찾습니다(인터뷰를 → 인터뷰). 형태소 분석은 하지 않습니다.
- 철회·대체된 항목은 기본 검색에서 빠집니다(`--all`로 포함).

## CLI

```sh
npm run memory -- add --kind fact --text "발표일은 12월 18일" --tag 일정 --id deadline
npm run memory -- add --kind fact --text "예산 50만 원" --source document --doc 회의록.md --quote "예산 50만 원으로 확정"
npm run memory -- add --kind inference --text "일정이 빠듯하다" --basis deadline --confidence medium
npm run memory -- search --text "일정" [--tag 일정] [--kind fact] [--all]
npm run memory -- get ID | confirm ID | retract ID
npm run memory -- from-run 실행ID
```

`from-run`은 완료된 단계의 출력 포트마다 추론 하나를 만듭니다(신뢰도 medium, 태그: 단계 ID와 실행 ID 앞 8자리). 4,000자를 넘는 출력은 잘라 저장하지 않고 건너뜁니다. 같은 실행을 다시 가져오면 이미 있는 항목은 건너뜁니다.

## 워크플로 단계에서 쓰기 (`memory_search` 도구)

- 위험도 LOW, 읽기 전용이라 정책상 승인 없이 실행됩니다.
- `.env`의 `AGENT_RUNTIME_ALLOWED_TOOLS`에 `memory_search`를 넣어야 `workflow`·`request` 명령이 메모리를 엽니다. 단계의 `tools`가 `Auto`이거나 `memory_search`를 포함해야 모델에 보입니다.
- 모델은 항목마다 `kind: "확정 사실"` 또는 `"추론"`을 받고, 추론은 사실처럼 단정하지 말라는 지시를 받습니다. 한 번에 최대 8개를 돌려줍니다.
- 저장 위치는 `AGENT_MEMORY_DB`, 없으면 실행 기록과 같은 SQLite 파일(`memory_entries` 표)입니다.

## PoC 한계

- 모든 항목을 읽어 메모리 안에서 순위를 매깁니다. 최대 5,000개로 제한했습니다. 제품에서는 Rust Core 저장소의 색인(FTS 등)으로 옮깁니다.
- 의미 검색(임베딩)은 없습니다. 키워드와 태그만 씁니다.
- 생성기는 아직 `memory_search`를 계획에 넣지 않습니다. 쓰려면 workflow JSON의 단계 `tools`에 직접 넣으세요.
