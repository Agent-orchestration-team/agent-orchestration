import { textStats } from './text-stats.js';

// effect: "none" 도구의 구현을 모으는 폴더입니다. 이 폴더는 자기 밖의 것을 import하지 않고 전역 입출력도 쓰지 않습니다
// (tests/tool-purity.test.ts). 인수가 잘못되면 undefined를 돌려줍니다.
export type Calculator = (args: unknown) => Record<string, number> | undefined;
export const calculators: ReadonlyMap<string, Calculator> = new Map([['text_stats', textStats]]);
