import { createHash } from "node:crypto";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { StandaloneCleanIntakeValveReservation } from "../../src/application/tasks/cleaning/standalone-clean-intake-valve-transition.js";
import { StandaloneCleanIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "./action-context.js";
import { createStandaloneCleanIntakeValveContext, standaloneCleanIntakeValveRuntime } from "./standalone-clean-intake-valve.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";
import { waterPumpBinding } from "./water-pump.js";

export function standaloneCleanPumpSeed(stage = CleanStage.Inspect) {
  const input = createStandaloneCleanIntakeValveContext(stage), { content_hash: _hash, ...snapshot } = input.task.value.snapshot;
  const content = { ...snapshot, actions: { ...snapshot.actions, standalone_clean: { ...snapshot.actions.standalone_clean,
    aspirate: { delta_steps: 40000, speed_raw: 1300 }, before_dispense_wait_ms: 73 } } };
  const axis = input.device.value.resources.X;
  if (axis.position.knowledge !== StateCertainty.Known || axis.board_position.knowledge !== StateCertainty.Known) throw new Error("Known axis required.");
  const device = { ...input.device, value: { ...input.device.value, capabilities: { ...input.device.value.capabilities, SYRINGE: input.device.value.capabilities.X },
    resources: { ...input.device.value.resources, SYRINGE: { ...axis, position: { ...axis.position, value: 0 }, board_position: { ...axis.board_position, value: 0 } } } } };
  const progress = input.task.value.progress; if (progress?.action !== ActionType.Clean) throw new Error("Standalone clean required.");
  return { ...input, device, task: { ...input.task, value: { ...input.task.value, progress: { ...progress, dependency_versions: intakeDependencyVersions(device, []) },
    snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } } };
}
export function createStandaloneCleanIntakePumpContext() {
  const input = standaloneCleanPumpSeed(CleanStage.IntakeValve), valve = StandaloneCleanIntakeValveReservation.create(input), changes = valve.reservation.changes;
  const result = valve.settle({ task: changes[0].replacement, device: changes[1].replacement, now_ms: 1500 }, waterValveBinding, createWaterValveObservation(valve), fixtureId(510));
  return { ...input, task: result.changes[0].replacement, device: result.changes[1].replacement, now_ms: 2000,
    execution_identity: { unit_id: waterPumpBinding.unit_id, operation_id: waterPumpBinding.operation_id, pause_id: fixtureId(511) } };
}
export async function standaloneCleanIntakePumpRuntime() {
  const env = await standaloneCleanIntakeValveRuntime(standaloneCleanPumpSeed());
  try {
    if ((await env.valve.execute(env.valveRequest())).status !== WaterValveExecutionStatus.Succeeded) throw new Error("Standalone intake valve failed.");
    return { ...env, pump: new StandaloneCleanIntakePumpExecutor(env.options), pumpRequest: env.request };
  } catch (error) { await env.port.close(); throw error; }
}
