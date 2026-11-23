import { posix } from "node:path";

const application = "shared-service/src/application";
const actions = application + "/actions";
const tasks = application + "/tasks";
const transfer = tasks + "/transfer";
const cleaning = tasks + "/cleaning";

function packageOwner(file, source) {
  for (const root of [actions, transfer, cleaning]) {
    if (file.startsWith(root + "/")) {
      const [first, child] = file.slice(root.length + 1).split("/");
      return child === undefined ? root : root + "/" + first;
    }
  }
  if (source.startsWith(transfer + "/") && file.startsWith(tasks + "/")) {
    const [group, child] = file.slice(tasks.length + 1).split("/");
    if (child !== undefined) return tasks + "/" + group;
  }
  return file.startsWith(tasks + "/primitives/") ? tasks + "/primitives" : undefined;
}

export function packageImportViolation(source, target) {
  const owner = packageOwner(target, source);
  if (owner === undefined) return undefined;
  const entry = owner + "/index.js";
  const caller = packageOwner(source, source);
  if (caller?.startsWith(cleaning + "/") && owner === cleaning) return source + ": import from a cleaning subpackage entry instead of " + target;
  if (caller === cleaning + "/shared" && owner.startsWith(cleaning + "/") && caller !== owner) {
    return source + ": shared cleaning code cannot depend on " + owner;
  }
  if (caller !== owner) {
    if (target !== entry) return `${source}: import from the package entry ${entry} instead of ${target}`;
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

export function packageImportCycles(graph) {
  const covered = new Set(), violations = [];
  for (const file of graph.keys()) {
    if (covered.has(file) || !(file.startsWith(actions + "/") || file.startsWith(tasks + "/"))) continue;
    const cycle = cycleFrom(graph, file);
    if (cycle) {
      for (const member of cycle) covered.add(member);
      violations.push("application import cycle: " + cycle.map(member => posix.relative(application, member)).join(" -> "));
    }
  }
  return violations;
}
