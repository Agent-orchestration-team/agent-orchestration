# Guidance 패턴 (팀 검토 전 초안)

Guidance는 생성기가 워크플로를 만들 때 따르는 작업 절차입니다. 패턴 하나는 ID, 버전, 출처, 적용 조건, 순서 있는 단계로 이루어집니다. `--pattern <ID>`로 고르면 생성기는 각 단계를 서로 다른 Work Step에 한 번씩, 정해진 순서대로 연결해야 합니다. 연결이 틀리면 검증에서 `PATTERN_STAGE_MAPPING` 또는 `PATTERN_STAGE_ORDER`로 막힙니다.

## 등록된 패턴

| ID@버전 | 단계 | 언제 쓰나 | 상태 |
|---|---|---|---|
| ID@버전 | 종류 | Reference | 단계 | 언제 쓰나 | 상태 |
|---|---|---|---|---|---|
| `decision-tradeoffs@2` | Provided | Atlassian Team Playbook, [DACI](https://www.atlassian.com/team-playbook/plays/daci) | background → options → recommendation → review | 정해진 대안을 결정 요인으로 비교·추천 | 초안 |
| `double-diamond@0.1` | Provided | Design Council, [Framework for Innovation](https://www.designcouncil.org.uk/our-resources/framework-for-innovation/) | discover → define → develop → deliver → review | 자료에서 문제를 찾고 해결안까지 제안 | 초안 |
| `decision-tradeoffs@1` | 내부 | 없음 (개발 기록) | scope → compare → recommend → review | 옛 기록·패턴 평가 호환용 | 내장 |
| `research-synthesis@0.1` | 내부 | 없음 (일반 조사 절차) | question → extract → synthesize → review | 여러 자료로 한 질문에 답하기 | 초안 |
| `document-drafting@0.1` | 내부 | 없음 (일반 글쓰기 절차) | outline → draft → review | 독자가 정해진 문서를 처음부터 쓰기 | 초안 |

**Provided Guidance**는 GitBook 13장의 원칙대로 신뢰할 수 있는 Reference를 분석해 만든 패턴입니다. 사용자가 고를 수 있는 Guidance로 보이며 `reference`(제목, https 주소)가 반드시 있어야 합니다. **내부 패턴**은 Reference가 없는 일반 절차입니다. 생성기가 ID로 쓸 수는 있지만 Guidance로 내보이지 않습니다. Reference 없는 절차를 Guidance로 보여 주면 "허위 출처 금지" 원칙에 걸리기 때문입니다. `kind`를 생략하면 내부 패턴입니다.

`decision-tradeoffs@2`는 DACI 결정 문서의 항목(Background, Relevant data, Decision factors, Options considered, Action items)을 AI 작업 단계로 옮긴 것입니다. 역할 지정(Driver, Approver, Contributors, Informed)과 최종 결정은 사람이 하므로, 추천 단계는 결정을 대신 확정하지 않습니다. `--pattern decision-tradeoffs`는 가장 높은 버전(2)을 씁니다. 버전 1은 옛 기록과 `evaluate:pattern` 비교를 위해 남겨 두었습니다.

단계 내용은 `guidance/*.json`에 있고, `npm.cmd run guidance`로 전체를 볼 수 있습니다(Provided가 먼저 나옵니다).

## 사용

```powershell
npm.cmd run guidance
npm.cmd run request -- --request "인터뷰 자료로 문제를 찾고 개선안을 제안해줘" --pattern double-diamond --plan-only
```

`request`와 `task` 명령은 시작할 때 `guidance/` 폴더(또는 `AGENT_GUIDANCE_DIR`)의 JSON을 모두 읽어 등록합니다. 같은 ID라면 버전이 가장 높은 것을 씁니다.

## 패턴 파일 형식

```json
{
  "id": "소문자-영문-ID",
  "version": "0.1",
  "kind": "provided 또는 internal (생략하면 internal)",
  "reference": {"title": "Reference 이름", "url": "https://... (provided일 때 필수)"},
  "source": "어디서 왔는지 (500자 이내)",
  "appliesTo": ["이 패턴이 맞는 요청 (최대 10개)"],
  "stages": [
    {"location": "단계-ID", "kind": "work", "content": "이 단계에서 할 일과 지킬 기준"},
    {"location": "review", "kind": "final_review", "content": "최종 검토에서 대조할 것"}
  ]
}
```

- 단계는 1~12개이고 `location`은 서로 달라야 합니다.
- `final_review`는 많아야 하나이며 마지막 단계여야 합니다.
- 내용을 바꾸면 `version`을 올리세요. 실행 기록과 생성 기록에는 `ID@버전`이 남아서, 옛 기록이 어떤 절차로 만들어졌는지 추적할 수 있습니다.

## 팀 검토에서 볼 것

1. 단계 수와 이름이 팀이 실제로 일하는 방식과 맞는가.
2. 각 단계 `content`에 완료 기준이 들어 있는가(무엇이 나오면 끝인가).
3. `appliesTo`가 다른 패턴과 겹치지 않는가. 겹치면 어떤 요청에 어떤 패턴을 쓸지 정합니다.
4. 검토가 끝난 패턴은 버전을 `1`로 올리고, 이 표의 상태를 "확정"으로 바꿉니다.

## 측정

새 패턴 3개는 패턴마다 요청 2개씩, 모두 6개의 평가 사례가 있습니다(`examples/generator/evaluation-cases-guidance.json`). 생성 결과가 패턴 단계를 순서대로 하나씩 연결하지 않으면 자동 기준에서 실패합니다.

```powershell
npm.cmd run evaluate:generation -- --demo --cases examples/generator/evaluation-cases-guidance.json
npm.cmd run evaluate:generation -- --live --cases examples/generator/evaluation-cases-guidance.json
```

live는 6회 생성이라 약 30크레딧입니다. 사람 검토 항목은 "단계 지시가 요청에 맞게 구체화됐는가(패턴 문구만 복사하지 않았는가)"가 핵심입니다. 내장 `decision-tradeoffs`는 패턴 유무를 비교하는 `npm.cmd run evaluate:pattern`으로 따로 잽니다.
