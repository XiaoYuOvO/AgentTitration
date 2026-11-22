import { posix } from "node:path";

const actions = "shared-service/src/application/actions";

function actionPackage(file) {
  if (!file.startsWith(actions + "/")) return undefined;
  const [first, child] = file.slice(actions.length + 1).split("/");
  return child === undefined ? actions : actions + "/" + first;
}

export function actionImportViolation(source, target) {
  const owner = actionPackage(target);
  if (owner === undefined) return undefined;
  const entry = owner + "/index.js";
  if (actionPackage(source) !== owner) {
    if (target !== entry) return `${source}: import from the action package entry ${entry} instead of ${target}`;
  } else if (target === entry) {
    return `${source}: import the local implementation directly instead of ${entry}`;
  }
}

function cycleFrom(graph, start) {
  const queue = [start], parent = new Map([[start, undefined]]);
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    for (const target of graph.get(current) ?? []) {
      if (target === start) {
        const path = [start];
        for (let file = current; file !== undefined; file = parent.get(file)) path.push(file);
        return path.reverse();
      }
      if (parent.has(target)) continue;
      parent.set(target, current);
      queue.push(target);
    }
  }
}

export function actionImportCycles(graph) {
  const covered = new Set(), violations = [];
  for (const file of graph.keys()) {
    if (!actionPackage(file) || covered.has(file)) continue;
    const cycle = cycleFrom(graph, file);
    if (cycle) {
      for (const member of cycle) covered.add(member);
      violations.push("action import cycle: " + cycle.map(member => posix.relative(actions, member)).join(" -> "));
    }
  }
  return violations;
}
