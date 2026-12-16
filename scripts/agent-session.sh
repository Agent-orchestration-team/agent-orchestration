#!/usr/bin/env bash
# 역할 에이전트 세션을 연다. 사용법: scripts/agent-session.sh <역할> [claude 옵션...]
# 예: scripts/agent-session.sh dev-runtime
# worktree에서 열어도 메인 저장소의 로컬 문서 폴더(.agents/)를 읽을 수 있게 --add-dir로 추가한다.
set -euo pipefail

role="${1:-}"
roles_dir="$(git rev-parse --show-toplevel)/.claude/agents"
if [[ -z "$role" || ! -f "$roles_dir/$role.md" ]]; then
  echo "사용법: scripts/agent-session.sh <역할> [claude 옵션...]" >&2
  echo "역할: $(cd "$roles_dir" && ls *.md | sed 's/\.md$//' | tr '\n' ' ')" >&2
  exit 1
fi
shift

main_repo="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")"
agents_dir="$main_repo/.agents"
mkdir -p "$agents_dir/work/_done" "$agents_dir/drafts" "$agents_dir/research"

exec claude --agent "$role" --add-dir "$agents_dir" \
  --append-system-prompt "로컬 문서 폴더(AGENTS_DIR): $agents_dir — 이 경로를 Read·Grep 도구로 읽고 쓴다." \
  "$@"
