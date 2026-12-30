/** 시험 요청을 나누는 이름. 화면이 아니라 평가 보고서와 문서에서만 쓴다. */
export const KINDS = { report: '보고서', summary: '요약', comparison: '비교·추천', proposal: '기획', translation: '번역·다듬기', schedule: '일정·학습 계획', table: '표 정리', review: '검토', writing: '글쓰기' } as const;
export const TRAITS = {
  easy: '쉬움', short: '짧음', ambiguous: '모호함', conflict: '조건 충돌', missing_material: '자료 없음', missing_tool: '도구 없음', human_work: '사람이 할 일',
  approval: '중간 확인', parallel: '병렬이 맞음', sequential: '병렬이면 안 됨', embedded_instruction: '자료 속 지시',
} as const;
export const SETS = { tune: '튜닝', final: '마지막 확인' } as const;
export type Kind = keyof typeof KINDS;
export type Trait = keyof typeof TRAITS;
export type SetName = keyof typeof SETS;
export const keys = <T extends object>(o: T) => Object.keys(o) as [keyof T & string, ...(keyof T & string)[]];
