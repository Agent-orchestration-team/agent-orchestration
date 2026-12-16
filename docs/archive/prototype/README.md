# 디자인 프로토타입 기록

현재 앱의 화면 구성과 디자인은 개인 작업으로 만든 **Agent Workspace UX 프로토타입**(React·Tauri, 2026-10~12)에서 가져왔습니다. 2026-12-15 통합에서 프로토타입의 앱 셸과 화면 구조를 유지하고, 내부 기능은 이 저장소의 Runtime과 Rust 명령으로 교체했습니다.

## 가져온 것

| 영역 | 내용 |
| --- | --- |
| 앱 셸 | 따뜻한 회백색 바탕의 둥근 창, 앱 자체 타이틀바(사이드바·뒤로·앞으로·검색), macOS 신호등 재배치, 아이콘 레일과 마우스를 올리면 펼쳐지는 상세 사이드바 |
| Home | 중앙 정렬 소개 문구, 라벨이 있는 업무 입력창(아이콘·첨부 버튼·오른쪽 정렬 선택 메뉴·테두리형 시작 버튼), 추천 카드 3개, 하단 상태 줄 |
| Workflow 화면 | 상단 Workflow 바, Canvas/Steps 전환, React Flow 그래프, 오른쪽 Inspector(Preview·Step 탭)와 하단 실행 버튼, 실행 전 확인 창 |
| 그래프 표현 | Input 파랑·Work Step 보라·Output 초록의 헤더와 아이콘, `WORK STEP 01` 형식 라벨, 1.75px 곡선과 작은 화살촉, 같은 열 연결의 바깥쪽 우회, 3열 접힘 기본 배치 |
| 실행·결과 | 진행 막대와 단계 상태 배지가 있는 실행 화면, Activity·Artifacts 탭, 결과 문서와 오른쪽 카드로 구성된 결과 화면 |
| 목록·설정 | Workflows 카드 목록과 탭·검색, Runs 통계와 표, Artifacts 카드, 설정 카드 행 |

## 바꾼 것

- 프로토타입의 실행 엔진(Rust → Node Sidecar → LangGraph 합성 fixture), SQLite·IndexedDB 저장소, Canonical Workflow 스키마와 편집기(노드·연결 추가, Undo/Redo, 자연어 수정 제안), DEMO-01~07 시나리오는 가져오지 않았습니다.
- 계획 생성·실행·조회는 이 저장소의 `agent_task`, `workspace_query`, `receive_user_input`을 사용합니다. 그래프는 Runtime이 저장한 계획을 읽기 전용으로 보여 주며 카드 배치만 기억합니다.
- 입력창의 모델·추론 수준 선택은 Runtime의 실행 모드(Demo/Live) 선택으로 바꿨습니다. 실제 모델은 `packages/agent-runtime/.env`에서 정합니다.
- 팀 앱의 다크 테마와 채팅형 대화 화면은 프로토타입 디자인으로 대체했습니다. 팀 앱의 Core 수신 확인은 Settings의 연결 확인으로 옮겼습니다.

프로토타입의 상세 설계 결정·검증 기록은 개인 작업 폴더에 남아 있으며 이 저장소에는 포함하지 않았습니다.
