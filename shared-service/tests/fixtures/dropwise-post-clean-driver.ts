import { randomUUID } from "node:crypto";
import {
  DeliveredPostCleanDriver, type DeliveredPostCleanDriverRequest,
} from "../../src/application/tasks/cleaning/delivered-post/index.js";
import type { CleanDriverOptions as DeliveredPostCleanDriverOptions } from "../../src/application/tasks/cleaning/shared/index.js";
import { fixtureId } from "./action-context.js";
import { completionIdentity, dropwiseCompletionRuntime } from "./dropwise-completion.js";
import { completeDropwiseTaskCommit } from "../../src/application/tasks/transfer/dropwise/index.js";
import { dropwiseParent } from "./dropwise-next-portion.js";

export async function dropwisePostCleanDriverRuntime(independent = false) {
  const env = await dropwiseCompletionRuntime(false, false, 2, 23, {
    water_position: 0, water_source_id: fixtureId(independent ? 44 : 43),
  });
  try {
    const options: DeliveredPostCleanDriverOptions = { ...env.options, snapshot_refs: { ...env.options.snapshot_refs }, next_id: randomUUID };
    const actor = new DeliveredPostCleanDriver(options);
    const currentRequest = (): DeliveredPostCleanDriverRequest => {
      const input = env.current(), parent = dropwiseParent(input), child = parent.clean_progress;
      if (!child) throw new Error("Post-clean child required.");
      return { task_id: input.task.entity_id, expected_task_version: input.task.value.task_version,
        identity: { action_id: parent.action_id, action_index: parent.action_index, node_id: child.node_id },
        correlation: { request_id: randomUUID() } };
    };
    const completeCandidate = () => completeDropwiseTaskCommit(env.current(), completionIdentity(env.current()));
    return { ...env, options, actor, currentRequest, completeCandidate };
  } catch (error) { await env.close(); throw error; }
}
