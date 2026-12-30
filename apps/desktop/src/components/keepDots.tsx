/**
 * A line may break after a middle dot, never before it. The dot and the character before it go in a span that does not
 * wrap, so the text itself (copying, accessible names, textContent) stays as written. The outer span keeps the text in
 * one piece when the parent is a flex container.
 */
export function keepDots(text: string) {
  const parts = text.split(/(\S(?:\s*·)+)/u);
  if (parts.length === 1) return text;
  return <span>{parts.map((part, i) => (i % 2 ? <span className="keep-dot" key={i}>{part}</span> : part))}</span>;
}
