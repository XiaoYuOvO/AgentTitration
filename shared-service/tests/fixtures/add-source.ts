import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanSkipBasisKind } from "../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { SourceContainerKind } from "../../../contracts/src/sources.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { initialAddProgress } from "../../src/application/actions/add-inspection-context.js";
import { inspectAdd, AddInspectionDecisionKind } from "../../src/application/actions/add-inspection.js";
import { preCleanPositionPolicy } from "../../src/application/tasks/primitives/position-execution-policy.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { fixtureId } from "./action-context.js";
import { createCleanDoneContext } from "./clean-done.js";

export function createAddSourceContext(cleaned = true): ActionContext {
  const base = createCleanDoneContext(true);
  if (cleaned) {
    const { changes: [task, device] } = preCleanPositionPolicy.prepareAdvance(base, fixtureId(6100), { operation_id: fixtureId(6101) });
    if (!device) throw new Error("Pre-clean handoff requires a liquid path update.");
    return { ...base, task: task.replacement, device: device.replacement, now_ms: 10000 };
  }
  const definition = ValidatedTaskDefinition.create(base.task), parent = base.task.value.progress, path = base.device.value.liquid_path;
  if (!definition || !parent || path.knowledge !== StateCertainty.Known) throw new Error("Fixed empty add required.");
  const source = definition.snapshot.sources.find(value => value.kind === SourceContainerKind.Grid && value.grid.x === 0 && value.grid.y === 0);
  const event_id = path.evidence_ids[0]; if (!source || !event_id) throw new Error("Grid source and empty evidence required.");
  const input: ActionContext = { ...base, task: { ...base.task, value: { ...base.task.value, progress: initialAddProgress(definition, 0, parent.node_id) } },
    device: { ...base.device, value: { ...base.device.value, liquid_path: { ...path, invalidated_by: null,
      last_source: { source_id: source.source_id, batch_id: source.batch_id, layout_id: definition.snapshot.layout.layout_id, layout_version: definition.snapshot.layout.version },
      skip_basis: { kind: CleanSkipBasisKind.SameSource, liquid_path_version: path.version, evidence_ids: [event_id], source_id: source.source_id,
        batch_id: source.batch_id, action: ActionType.Add } } } } };
  const inspected = inspectAdd(input, fixtureId(6102));
  if (inspected.kind !== AddInspectionDecisionKind.Advance || inspected.next_progress.stage !== AddStage.Source) throw new Error("Skipped clean required.");
  return { ...input, task: { ...input.task, value: { ...input.task.value, progress: inspected.next_progress } }, now_ms: 10000 };
}
