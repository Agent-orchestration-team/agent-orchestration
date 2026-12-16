import { backend } from './providers/config.js';
import { listFactchatModels } from './providers/factchat.js';
import { gatewayReport } from './workflow-agent/model-connect.js';
import { AgentError } from './types.js';

// .env의 후보 모델이 학교 FactChat 모델 목록에 실제로 있는지 확인합니다(모델 목록 조회 1회, 모델 호출 없음, 키는 출력하지 않음).
try {
  if (backend(process.env) !== 'factchat') throw new AgentError('모델 목록 확인은 AI_BACKEND=factchat일 때만 됩니다.');
  const report = await gatewayReport(process.env, () => listFactchatModels(process.env));
  console.log(report.lines.join('\n'));
  if (!report.allAvailable) process.exitCode = 1;
} catch (e) { console.error(e instanceof AgentError || (e instanceof Error && /[가-힣]/.test(e.message)) ? e.message : '모델 확인 오류'); process.exitCode = 1; }
