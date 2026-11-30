import { useContext, useLayoutEffect, useRef } from "react";
import { SessionContext } from "../app/workSession";

export function useListPosition(scope: string, ready: boolean) {
  const session = useContext(SessionContext);
  const head = useRef<HTMLDivElement>(null);
  const listKey = scope + ":position";
  useLayoutEffect(() => {
    const main = head.current?.closest("main");
    if (!ready || !session || !main) return;
    const remembered = session.get(listKey) as { scroll: number; row?: string } | undefined;
    if (remembered && (document.activeElement === document.body || main.contains(document.activeElement))) {
      const target = Array.from(main.querySelectorAll<HTMLButtonElement>("[data-row]")).find(el => el.dataset.row === remembered.row);
      if (target || !remembered.row) {
        target?.focus({ preventScroll: true });
        main.scrollTop = remembered.scroll;
      } else {
        const heading = head.current?.querySelector("h1");
        if (heading) { heading.tabIndex = -1; heading.focus(); }
        main.scrollTop = 0;
      }
    }
    function remember(event: Event) {
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-row]")?.dataset.row : undefined;
      const previous = session?.get(listKey) as { row?: string } | undefined;
      session?.set(listKey, { scroll: main!.scrollTop, row: row ?? previous?.row });
    }
    main.addEventListener("scroll", remember);
    main.addEventListener("click", remember, true);
    return () => { main.removeEventListener("scroll", remember); main.removeEventListener("click", remember, true); };
  }, [ready, listKey, session]);
  return head;
}
