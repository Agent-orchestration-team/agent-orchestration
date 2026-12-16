# Agent Workspace 제품 개요

Agent Workspace는 자연어 업무 요청을 검토할 수 있는 Workflow 계획으로 바꾸고, 사용자가 승인한 계획을 실행해 결과물을 남기는 데스크톱 애플리케이션입니다. 핵심 원칙은 **실행 전에 보여 주고, 승인 후에 실행하고, 결과와 근거를 남긴다**입니다.

## 사용 흐름

| 단계 | 화면 | 사용자가 하는 일 |
| --- | --- | --- |
| 1. 요청 | Home | 할 일을 쓰고 텍스트 자료를 첨부합니다. Demo(고정 예시) 또는 Live(실제 AI)를 고릅니다. |
| 2. 계획 확인 | Workflow 미리보기 | Runtime이 만든 단계와 연결을 그래프로 확인합니다. 단계별 목적·작업 지시·입출력과 계획 전문을 읽습니다. |
| 3. 승인 | 실행 전 확인 창 | 필요한 자료를 채우고, 모드와 전송 자료를 확인한 뒤 승인합니다. |
| 4. 결과 | 실행 결과 | 답변 또는 초안·검토 의견을 읽고, 결과물을 내려받고, 단계별 기록을 확인합니다. |
| 5. 재사용 | Workflows · Runs · Artifacts | 저장된 계획을 다시 열어 새 자료로 실행하고, 과거 실행과 결과물을 찾습니다. |

![Home](screenshots/home.png)
![실행 결과](screenshots/run-result.png)

## 지원 범위

| 기능 | 상태 |
| --- | --- |
| Demo 계획·실행 | API 키 없이 Runtime 고정 응답으로 전체 흐름을 실행합니다. 입력에 맞춘 실제 AI 응답은 아닙니다. |
| Live 계획·실행 | `packages/agent-runtime/.env`의 FactChat 또는 OpenAI 설정으로 동작합니다. 팀 Windows 환경에서 FactChat 계획·승인·실행이 검증되었습니다. |
| 입력 자료 | 텍스트만 지원합니다. 첨부는 TXT·MD·CSV·JSON(파일당 2MiB, 요청 전체 20,000자, 자료 항목당 20,000자). 실행 단계 하나에 들어가는 입력과 작업 지시의 합은 40,000자까지이며, 넘으면 자르지 않고 `CONTEXT_LIMIT`로 중단합니다. |
| 기록 | 계획·실행·Markdown 결과물을 이 컴퓨터의 Runtime 폴더에 저장하고 앱에서 다시 조회합니다. |
| 미지원 | 실시간 단계 진행 표시, 실행 중 취소, 웹 검색·외부 도구·PDF 출력, 여러 Workflow 병렬 실행, 그래프 편집. |

앱 표시명은 **Agent Workspace**, 버전은 `0.1.0`입니다([`tauri.conf.json`](../../apps/desktop/src-tauri/tauri.conf.json)). 번들 식별자는 기존 값 `com.capstone.agentworkspace.integrated`를 유지했습니다. 최종 제출용 이름과 식별자는 확정 후 설치본·소개 자료·제출 양식에 함께 반영합니다.

## 배포 준비 상태

현재 데스크톱 브리지는 빌드 시점의 소스 경로에 있는 `packages/agent-runtime`과 시스템 Node를 사용합니다. 독립 설치본을 제출하려면 빌드 컴퓨터의 소스 폴더나 사용자 Node 설치 없이 실행되도록 Runtime을 함께 제공하고, 새 계정이나 깨끗한 지원 OS에서 설치부터 데모 실행·결과 재조회까지 검증해야 합니다.

실행 방법은 [프로젝트 README](../../README.md), 구성 요소는 [통합 아키텍처](../architecture/integrated-architecture.md), 최근 검증은 [통합 검증 기록](../validation/product-integration.md)을 참고하세요.
