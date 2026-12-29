/** For display only: a line may break after a middle dot, never before it. */
export const keepDots = (text: string) => text.replace(/ ·/g, "\u00a0·").replace(/(\S)·/g, "$1\u2060·");
