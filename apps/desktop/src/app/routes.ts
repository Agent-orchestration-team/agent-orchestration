import { taskIdPattern } from "../domain/plan";

export type Route =
  | { screen: "home" }
  | { screen: "library" }
  | { screen: "workflow"; taskId: string }
  | { screen: "runs" }
  | { screen: "run"; taskId: string; runId: string }
  | { screen: "artifacts" }
  | { screen: "settings" };
export type Screen = Route["screen"];

const plain: Record<string, Route> = {
  "/": { screen: "home" },
  "/workflows": { screen: "library" },
  "/runs": { screen: "runs" },
  "/artifacts": { screen: "artifacts" },
  "/settings": { screen: "settings" },
};

export function pathOf(route: Route): string {
  switch (route.screen) {
    case "home": return "/";
    case "library": return "/workflows";
    case "workflow": return `/workflows/${route.taskId}`;
    case "runs": return "/runs";
    case "run": return `/runs/${route.taskId}/${route.runId}`;
    case "artifacts": return "/artifacts";
    case "settings": return "/settings";
  }
}

export function routeOf(path: string): Route {
  if (plain[path]) return plain[path];
  const workflow = path.match(/^\/workflows\/([^/]+)$/);
  if (workflow && taskIdPattern.test(workflow[1])) return { screen: "workflow", taskId: workflow[1] };
  const run = path.match(/^\/runs\/([^/]+)\/([^/]+)$/);
  if (run && taskIdPattern.test(run[1]) && taskIdPattern.test(run[2]))
    return { screen: "run", taskId: run[1], runId: run[2] };
  return { screen: "home" };
}

export function sameRoute(a: Route, b: Route) {
  return pathOf(a) === pathOf(b);
}
