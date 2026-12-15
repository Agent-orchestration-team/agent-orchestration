import { create } from 'zustand';

type Entry = { session: string; index: number };
type Navigation = {
  canGoBack: boolean;
  canGoForward: boolean;
  goBack(): void;
  goForward(): void;
};
let entry: Entry | undefined;
let lastIndex = 0;
const stateKey = 'workspaceNavigation';
const storageKey = (session: string) => `workspace-navigation:${session}`;

export const useNavigation = create<Navigation>((_, get) => ({
  canGoBack: false,
  canGoForward: false,
  goBack() {
    if (get().canGoBack) history.back();
  },
  goForward() {
    if (get().canGoForward) history.forward();
  },
}));

function readEntry(): Entry | undefined {
  const value = history.state?.[stateKey];
  if (typeof value?.session === 'string' && Number.isSafeInteger(value.index) && value.index >= 0)
    return value;
}
function publish() {
  useNavigation.setState({
    canGoBack: !!entry && entry.index > 0,
    canGoForward: !!entry && entry.index < lastIndex,
  });
  if (entry) {
    try {
      sessionStorage.setItem(storageKey(entry.session), String(lastIndex));
    } catch {
      // Navigation still works for this app session without session storage.
    }
  }
}
export function initializeNavigation() {
  entry = readEntry();
  lastIndex = entry?.index ?? 0;
  if (entry) {
    try {
      const saved = Number(sessionStorage.getItem(storageKey(entry.session)));
      if (Number.isSafeInteger(saved) && saved >= lastIndex) lastIndex = saved;
    } catch {
      // Reload can safely disable an unknown forward history.
    }
  } else {
    entry = { session: crypto.randomUUID(), index: 0 };
    history.replaceState({ ...history.state, [stateKey]: entry }, '', location.href);
  }
  publish();
}
export function syncNavigation() {
  const next = readEntry();
  if (!next || next.session !== entry?.session) {
    initializeNavigation();
    return;
  }
  entry = next;
  publish();
}
export function pushLocation(path: string) {
  if (!entry) initializeNavigation();
  if (location.pathname === path) return;
  entry = { session: entry!.session, index: entry!.index + 1 };
  lastIndex = entry.index;
  history.pushState({ [stateKey]: entry }, '', path);
  publish();
}
export function replaceLocation(path: string) {
  if (!entry) initializeNavigation();
  history.replaceState({ ...history.state, [stateKey]: entry }, '', path);
  publish();
}
