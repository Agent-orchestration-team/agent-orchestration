# 작업 규칙: Jira · GitHub

작업과 버그는 **Jira KAN 프로젝트**에서만 관리하고, GitHub에는 코드와 PR만 둔다. 브랜치·커밋·PR에 Jira 키(`KAN-번호`)를 넣으면 GitHub for Jira 앱이 Jira 이슈의 개발 정보 칸에 자동으로 연결한다. 사람과 에이전트 모두 이 규칙을 따른다.

- Jira 보드: https://usuk1223.atlassian.net/jira/software/projects/KAN/boards/1
- GitHub 이슈는 새로 만들지 않는다. 이슈 작성 화면은 Jira 보드로 안내한다.

## 1. Jira 이슈

작업을 시작하기 전에 KAN 이슈가 있어야 한다. 없으면 먼저 만든다.

| 항목 | 규칙 |
| --- | --- |
| 크기 | 한 PR로 끝낼 수 있는 작업 하나. 크면 하위 작업으로 나눈다. |
| 유형 | 작업 단위는 `작업`, 작업을 나눈 조각은 `하위 작업`, 여러 작업을 묶는 큰 목표는 `에픽`. 버그는 `작업`에 `bug` 레이블을 붙인다. |
| 설명 (버그) | 현상 · 재현 방법 · 기대 동작 · 영역 · 환경(OS·Node·Rust·브랜치) · 확인한 것 · 완료 조건 |
| 설명 (작업) | 배경 · 할 일(체크리스트) · 영역 · 완료 조건(검증 결과를 남길 위치 포함) · 관련 자료 |

영역은 `화면(apps/desktop/src)`, `Rust(apps/desktop/src-tauri)`, `Runtime(agent-runtime)`, `CI·빌드`, `문서` 중에서 고른다. 확인한 사실과 추측을 구분해서 쓴다.

PR을 하다가 해결하지 못한 문제나 남은 작업이 생기면 PR 본문에 적지 말고 새 KAN 이슈로 만든다.

## 2. 브랜치·커밋·PR 이름

| 대상 | 형식 | 예 |
| --- | --- | --- |
| 브랜치 | `타입/KAN-번호-짧은-설명` | `fix/KAN-123-graph-drag-warning` |
| 커밋 | `KAN-번호 타입(범위): 요약` | `KAN-123 fix(graph): keep measured node sizes` |
| PR 제목 | `[KAN-번호] 타입(범위): 요약` | `[KAN-123] fix(graph): 노드 드래그 경고 수정` |

타입은 `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `ci` 중 하나. `develop`→`main`처럼 여러 이슈를 묶는 통합 PR은 예외다.

PR 제목과 브랜치 이름에 키가 없으면 **Jira 키** 검사(`.github/workflows/jira-key.yml`)가 실패한다. 커밋 키는 검사하지 않지만 Jira 개발 정보에 커밋이 보이도록 넣는다.

## 3. PR

- 본문은 `.github/PULL_REQUEST_TEMPLATE.md`의 섹션을 그대로 쓴다. `gh pr create`를 쓸 때는 템플릿 파일을 읽어 같은 섹션으로 `--body`를 채운다.
- PR에는 그 PR이 바꾼 것과 실제로 실행한 검증만 쓴다.
- CI(`ci.yml`의 프런트엔드·Runtime·Rust, `jira-key.yml`)가 모두 통과해야 머지한다.

## 4. Jira Automation 설정 (프로젝트 관리자, 한 번만)

GitHub 쪽 연결은 저장소의 키 규칙으로 끝난다. 상태 전환은 Jira에서 설정한다. GitHub에 Jira 토큰을 두지 않는다.

1. **GitHub for Jira** 앱으로 `Agent-orchestration-team` 조직이 연결되어 있다. 2026-12-16에 PR #11·#12가 KAN-44·KAN-34의 개발 정보에 잡히는 것을 확인했다.
2. KAN 프로젝트 설정 → 자동화에서 아래 규칙을 만든다. KAN 보드의 상태는 `해야 할 일` · `진행 중` · `검토 중` · `완료됨`이다.

| 트리거 | 조건 | 동작 |
| --- | --- | --- |
| 브랜치 생성됨 | 상태가 `해야 할 일` | `진행 중`으로 전환 |
| 풀 리퀘스트 생성됨 | 브랜치 조건 | `검토 중`으로 전환 |
| 풀 리퀘스트 병합됨 | 브랜치 조건 | `완료됨`으로 전환 |
| 풀 리퀘스트 거부됨 | 브랜치 조건 | `진행 중`으로 전환 |

**브랜치 조건:** 고급 비교 조건 `{{pullRequest.sourceBranch}}` 포함 `{{issue.key}}`. PR 본문에 "관련"으로 적은 키도 Jira에서는 그 PR에 연결된 이슈로 잡히므로, 이 조건이 없으면 관련 이슈와 에픽까지 함께 전환된다.

3. 확인: 테스트 이슈로 브랜치를 만들고 PR을 열고 머지해 보면서 이슈 상태와 개발 정보 칸을 확인한다.
