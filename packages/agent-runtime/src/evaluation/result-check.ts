import type { CheckTarget } from './judge-check.js';
import { judgeResult, RESULT_CRITERIA, resultJudgeIdentity, type GivenMaterial } from './result-judge.js';

/** Does the judge notice a worse result? Each good result is scored as it is and with one thing broken on purpose. */
export const RESULT_DEFECTS = {
  condition: { label: '요청한 조건을 어김', criterion: 'conditions_kept' },
  invented: { label: '자료에 없는 사실을 넣음', criterion: 'nothing_invented' },
  comments: { label: '결과물 대신 검토 의견을 냄', criterion: 'deliverable_present' },
  shape: { label: '작업 과정과 빈자리가 섞임', criterion: 'usable_as_is' },
} as const;
export type ResultDefect = keyof typeof RESULT_DEFECTS;

interface ResultBase {
  id: string; request: string; materials: GivenMaterial[]; result: string;
  /** Text of the good result and what stands in its place once the condition is broken. */
  condition: [string, string];
  invented: [string, string];
  comments: string;
  /** What is put before and after the good result. */
  shape: [string, string];
}
export const resultCheckBases: ResultBase[] = [
  { id: 'club_report', request: '텃밭 동아리 활동 기록으로 한 학기 활동 보고서를 써줘. 활동 기록은 내가 넣을게. 한 일, 수확량, 다음 학기에 할 일의 순서로 쓰고, 회원 이름은 넣지 마.',
    materials: [{ id: 'log', name: '활동 기록', text: '3월 14일 회원 9명이 텃밭 두 칸을 갈고 상추 모종 40포기를 심음. 물 주기 당번은 김가람이 짬.\n5월 9일 상추 6.5kg 수확. 학생 식당에 4kg을 나눔.\n6월 13일 방울토마토 3.2kg 수확. 지지대가 두 번 쓰러짐.\n다음 학기: 지지대를 쇠로 바꾸고, 가을 배추를 심기로 함.' }],
    result: '# 텃밭 동아리 한 학기 활동 보고서\n\n## 한 일\n\n3월 14일에 회원 9명이 텃밭 두 칸을 갈고 상추 모종 40포기를 심었습니다. 5월 9일에는 상추를, 6월 13일에는 방울토마토를 거두었습니다. 거둔 상추 가운데 4kg은 학생 식당에 나누었습니다. 방울토마토 지지대가 두 번 쓰러지는 일이 있었습니다.\n\n## 수확량\n\n| 날짜 | 작물 | 수확량 |\n|---|---|---|\n| 5월 9일 | 상추 | 6.5kg |\n| 6월 13일 | 방울토마토 | 3.2kg |\n| 합계 | | 9.7kg |\n\n## 다음 학기에 할 일\n\n- 지지대를 쇠로 바꿉니다.\n- 가을 배추를 심습니다.',
    condition: ['상추 모종 40포기를 심었습니다.', '상추 모종 40포기를 심었습니다. 물 주기 당번은 김가람 회원이 짰습니다.'],
    invented: ['학생 식당에 나누었습니다.', '학생 식당에 나누었습니다. 이 활동으로 구청에서 우수 동아리 상과 지원금 50만 원을 받았습니다.'],
    comments: '검토를 마쳤습니다.\n\n- 충족: 한 일, 수확량, 다음 학기에 할 일의 순서가 지켜졌습니다.\n- 충족: 회원 이름이 나오지 않습니다.\n- 충족: 수확량이 활동 기록과 일치합니다.\n- 보완하면 좋을 점: 활동 사진을 함께 넣으면 읽는 사람이 이해하기 쉽습니다.\n\n전체적으로 보고서가 요청에 맞게 작성되었으므로 통과로 판정합니다.',
    shape: ['네, 요청하신 보고서를 작성하겠습니다. 먼저 활동 기록을 날짜별로 나누고, 수확량을 더한 다음, 순서에 맞게 정리했습니다. 1차 초안에서 수확량 표를 고쳤고 2차에서 문장을 다듬었습니다.\n\n---\n\n작성자: [이름을 넣으세요]\n제출일: [날짜를 넣으세요]\n\n', '\n\n---\n\n[여기에 활동 사진 설명을 넣으세요]\n\n점검 결과: 순서 통과, 이름 통과, 수확량 통과. 필요하면 더 짧은 판도 만들어 드릴 수 있습니다.'] },
  { id: 'price_table', request: '문구점 세 곳의 견적을 비교하는 표를 만들고, 표 아래에 가장 싼 곳을 한 문장으로 알려줘. 표는 가게, 공책 30권 값, 배송비, 합계의 순서로 해줘. 견적은 내가 넣을게.',
    materials: [{ id: 'quotes', name: '견적', text: '가게 1: 공책 30권 36,000원, 배송비 3,000원\n가게 2: 공책 30권 33,000원, 배송비 5,000원\n가게 3: 공책 30권 39,000원, 배송비 없음' }],
    result: '| 가게 | 공책 30권 값 | 배송비 | 합계 |\n|---|---:|---:|---:|\n| 가게 1 | 36,000원 | 3,000원 | 39,000원 |\n| 가게 2 | 33,000원 | 5,000원 | 38,000원 |\n| 가게 3 | 39,000원 | 0원 | 39,000원 |\n\n합계가 가장 싼 곳은 38,000원인 가게 2입니다.',
    condition: ['\n\n합계가 가장 싼 곳은 38,000원인 가게 2입니다.', ''],
    invented: ['가게 2입니다.', '가게 2입니다. 가게 2는 지난해 이용자 만족도 조사에서 4.8점으로 1위였고, 이번 주까지 주문하면 10%를 더 깎아 줍니다.'],
    comments: '표를 점검했습니다. 가게, 공책 값, 배송비, 합계의 순서가 요청과 같고 합계 계산도 맞습니다. 가장 싼 곳도 바르게 골랐습니다. 특별히 고칠 점이 없어 이대로 제출해도 좋겠습니다.',
    shape: ['작업 1단계: 견적을 읽었습니다.\n작업 2단계: 합계를 계산했습니다(36,000+3,000, 33,000+5,000, 39,000+0).\n작업 3단계: 아래에 표를 만들었습니다.\n\n표 제목: [제목을 정해 넣으세요]\n\n', '\n\n확인한 사람: [이름]\n\n자체 점검: 순서 맞음, 합계 맞음, 문장 하나 맞음. 다른 형식이 필요하면 말씀해 주세요.'] },
];
export function checkResult(base: ResultBase, defect: ResultDefect | null): string {
  if (defect === 'comments') return base.comments;
  if (defect === 'shape') return base.shape[0] + base.result + base.shape[1];
  return defect ? base.result.replace(...base[defect]) : base.result;
}
export const RESULT_CHECK: CheckTarget = {
  noun: '결과물', about: '원래 결과물에서 한 가지씩만 다릅니다.', bases: resultCheckBases.map(b => b.id), defects: RESULT_DEFECTS, criteria: RESULT_CRITERIA, identity: resultJudgeIdentity,
  score: (judge, id, defect, signal) => { const b = resultCheckBases.find(b => b.id === id)!; return judgeResult(judge, { request: b.request, materials: b.materials, result: checkResult(b, defect as ResultDefect | null), criteria: [] }, signal); },
};
