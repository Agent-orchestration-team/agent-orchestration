import { useLayoutEffect, useState, type RefObject } from "react";

/** Whether the element holds more lines than it shows. `off` keeps the last answer while nothing limits its height. */
export function useOverflow(ref: RefObject<HTMLElement | null>, content: unknown, off = false) {
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (off || !element) return;
    const measure = () => setOver(element.scrollHeight > element.clientHeight + 1);
    measure();
    // The panel's width changes the number of lines.
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, content, off]);
  return over;
}
