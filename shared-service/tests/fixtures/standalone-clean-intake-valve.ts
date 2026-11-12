import { createHash } from "node:crypto";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { CleanStage, TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { nextStandaloneCleanPosition } from "../../src/application/actions/standalone-clean-position.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { StandaloneCleanIntakeValveExecutor } from "../../src/application/tasks/standalone-clean-intake-valve-executor.js";
import { WaterPositionExecutionStatus as Status } from "../../src/application/tasks/water-position-execution.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { createStandaloneCleanPositionContext } from "./standalone-clean-position.js";
import { standaloneCleanPositionRuntime } from "./standalone-clean-position-runtime.js";

export function createStandaloneCleanIntakeValveContext(stage = CleanStage.IntakeValve) {
  const input = createStandaloneCleanPositionContext(stage), { content_hash: _hash, ...snapshot } = input.task.value.snapshot;
  const content = { ...snapshot, actions: { ...snapshot.actions, standalone_clean: { ...snapshot.actions.standalone_clean, intake_us: 850, valve_settle_ms: 37 } } };
  const task = { ...input.task, value: { ...input.task.value, snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } };
  const definition = ValidatedTaskDefinition.create(task), progress = task.value.progress;
  if (!definition || progress?.action !== ActionType.Clean) throw new Error("Fixed clean required.");
  const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: progress.waste_id }), resources = input.device.value.resources;
  const at = (axis: typeof resources.X, position: number) => { if (axis.position.knowledge !== PhysicalKnowledge.Known) throw new Error("Known position required."); return { ...axis, position: { ...axis.position, value: position } }; };
  const device = { ...input.device, value: { ...input.device.value, capabilities: { ...input.device.value.capabilities, VALVE: input.device.value.capabilities.X },
    resources: stage === CleanStage.IntakeValve ? { ...resources, X: at(resources.X, target.x_steps), Y: at(resources.Y, target.y_steps), Z: at(resources.Z, target.z_steps) } : resources } };
  return { ...input, device, task: { ...task, value: { ...task.value, progress: { ...progress, dependency_versions: intakeDependencyVersions(device, []) } } } };
}
export async function standaloneCleanIntakeValveRuntime(seed?: ActionContext, water_position?: number) {
  const env = await standaloneCleanPositionRuntime(true, false, { prepare_valve: true, seed: seed ?? createStandaloneCleanIntakeValveContext(CleanStage.Inspect),
    ...(seed ? { syringe_position: 0 } : {}), ...(water_position === undefined ? {} : { water_position }) });
  try {
    await env.advance(); await env.motion();
    if ((await env.query.execute(env.queryRequest())).status !== Status.Succeeded) throw new Error("Platform query failed.");
    await env.motion();
    if ((await env.query.execute(env.queryRequest())).status !== Status.Succeeded) throw new Error("Z query failed.");
    if (nextStandaloneCleanPosition(env.current()).kind === TransferPositionDecisionKind.Advance) await env.advance(); else await env.motion();
    return { ...env, valve: new StandaloneCleanIntakeValveExecutor(env.options), valveRequest: env.request };
  } catch (error) { await env.port.close(); throw error; }
}
