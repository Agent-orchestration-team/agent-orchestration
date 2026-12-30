import { attention } from "micromark-core-commonmark";

const mark = /[\p{P}\p{S}]/u;
const hangul = /\p{Script=Hangul}/u;
// Codes below zero are line endings and tabs; null is the end of the text.
const is = (kind: RegExp, code: number | null) => code !== null && code > 0 && kind.test(String.fromCharCode(code));

/**
 * CommonMark 0.31.2 (6.2) lets ** close after punctuation only before a space or punctuation, so in **「요약」**입니다
 * the asterisks stay. This also lets ** open or close between punctuation and Hangul. Only a run of
 * exactly two: 수량*(단가+배송비)*할인율 is a formula, and in *「요약」***입니다 a longer run would turn into emphasis.
 */
const strong: typeof attention = {
  ...attention,
  tokenize(effects, ok, nok) {
    const before = this.previous;
    return attention.tokenize.call(this, effects, after => {
      const run = this.events[this.events.length - 1][1];
      if (run.end.offset - run.start.offset === 2) {
        if (is(mark, before) && is(hangul, after)) run._close = true;
        if (is(hangul, before) && is(mark, after)) run._open = true;
      }
      return ok(after);
    }, nok);
  },
};

export default function koreanStrong(this: { data(): object }) {
  const data = this.data() as { micromarkExtensions?: unknown[] };
  (data.micromarkExtensions ??= []).push({ text: { 42: strong } });
}
