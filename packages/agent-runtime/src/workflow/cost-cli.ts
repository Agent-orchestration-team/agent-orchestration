import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SqliteWorkflowStore } from './sqlite-store.js';
import { costText, loadPricing, runCost } from './cost.js';
import { AgentError } from '../types.js';

// npm run cost -- 실행ID
const [runId, ...rest] = process.argv.slice(2);
let store: SqliteWorkflowStore | undefined;
try {
  if (!runId || rest.length) throw new AgentError('사용법: npm.cmd run cost -- 실행ID   (실행 ID는 npm.cmd run runs로 확인)');
  store = new SqliteWorkflowStore(resolve(process.env.AGENT_RUNTIME_DB?.trim() || fileURLToPath(new URL('../../.local/agent-runtime.sqlite', import.meta.url))));
  const run = store.get(runId);
  if (!run) throw new AgentError('실행 ID를 찾을 수 없습니다.');
  console.log(`실행 ${run.runId} (${run.status}, ${run.mode})\n${costText(runCost(run, loadPricing()))}`);
} catch (e) {
  console.error(e instanceof AgentError ? e.message : e instanceof SyntaxError ? 'AGENT_PRICING_FILE이 올바른 JSON이 아닙니다.' : '비용 계산 중 오류가 발생했습니다.');
  process.exitCode = 1;
} finally { store?.close(); }
