import type { SimulationBusinessPort } from "../ports/storage.js";
import { ActionRegistry } from "./actions/action-registry.js";
import { WaitAction } from "./actions/wait-action.js";
import { LocalTaskRunner } from "./tasks/local-task-runner.js";
import type { UvExecutionRequest } from "./tasks/uv-task-executor.js";
import type { buildResourceTaskAcceptance } from "./tasks/task-acceptance.js";
import type { ServiceApplicationOptions } from "./service-application.js";

export type PreparedServiceTask = Readonly<{
  draft: ReturnType<typeof buildResourceTaskAcceptance>; node_ids: readonly string[]; uv: UvExecutionRequest | null;
}>;
export async function driveServiceTask(options: ServiceApplicationOptions, prepared: PreparedServiceTask,
  store: SimulationBusinessPort): Promise<string | null> {
  const initial_task = prepared.draft.changes[0].replacement;
  if (prepared.uv !== null) {
    const result = await options.uv_factory({ store, snapshot: initial_task.value.snapshot }).execute(prepared.uv);
    return result.status === "succeeded" ? null : result.code;
  }
  const registry = new ActionRegistry();
  registry.register(new WaitAction());
  const runner = new LocalTaskRunner({ initial_task, registry, storage: options.storage,
    commits: { commit: (draft) => store.commit(draft) },
    context: (task) => ({ ...options.context(task), now_ms: options.clock.now() }) });
  for (;;) {
    const task = runner.status().task.value;
    if (task.status === "succeeded" || task.status === "failed" || task.status === "cancelled") return null;
    const result = await runner.execute({ operation: { kind: "advance", node_id: prepared.node_ids[task.action_index]! },
      commit_id: options.uuid(), correlation: { ...prepared.draft.correlation, action_id: task.action_ids[task.action_index]!,
        operation_id: options.uuid() } });
    if (result.status === "blocked" || result.status === "rejected") return result.code;
    const progress = result.task.value.progress;
    if (result.task.value.status === "running" && progress?.action === "等待" && progress.deadline_at !== null && !progress.completed) {
      const delay = Date.parse(progress.deadline_at) - options.clock.now();
      if (delay > 0) await options.clock.sleep(delay);
    }
  }
}
