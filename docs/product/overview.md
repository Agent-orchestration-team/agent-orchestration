# Agent Workspace 제품 개요

Agent Workspace는 자연어 업무 요청을 검토할 수 있는 Workflow 계획으로 바꾸고, 사용자가 승인한 계획을 실행해 결과물을 남기는 데스크톱 애플리케이션입니다. 사용자는 Home에서 요청을 작성하고, 계획과 필요한 자료를 확인하고, 실행 결과와 원래 계획을 연결해 살펴볼 수 있습니다.

| 기능 | 제품 및 검증 범위 |
| --- | --- |
| 계획과 승인 | 고정 예시 데모는 API 키 없이 실행합니다. 지원되는 Live 모드는 Provider 설정이 필요합니다. |
| 결과와 기록 | 데스크톱에서 로컬에 저장된 계획·실행·Markdown 결과물을 조회합니다. 일반 브라우저의 Workspace 탐색은 데모입니다. |
| 실행 환경 | 팀 저장소에 Windows 개발 앱의 데모와 Live 검증 기록이 있습니다. 등록·공모전용 설치본의 배포 환경 검증은 남아 있습니다. |

앱 표시명과 버전은 [`tauri.conf.json`](../../apps/desktop/src-tauri/tauri.conf.json)에 있습니다. 현재 표시는 `Agent Workspace Integrated`, 버전은 `0.1.0`입니다. 최종 제출용 이름은 확정 후 설치본·소개 자료·제출 양식에 함께 반영합니다.

## 배포 준비 상태

현재 데스크톱 브리지는 빌드 시점의 소스 경로에 있는 `agent-runtime`과 시스템 Node를 사용합니다. 독립 설치본을 제출하려면 빌드 컴퓨터의 소스 폴더나 사용자 Node 설치 없이 실행되도록 Runtime을 함께 제공하고, 새 계정이나 깨끗한 지원 OS에서 설치부터 데모 실행·결과 재조회까지 검증해야 합니다.

실행 방법은 [프로젝트 README](../../README.md), 구성 요소는 [통합 아키텍처](../architecture/integrated-architecture.md), 저장 조회 근거는 [Workspace 검증 기록](../validation/workspace-data-integration.md)을 참고하세요.
