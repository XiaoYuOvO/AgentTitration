import { createHash } from "node:crypto";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, EvidenceBasis, OperationPhase, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { DeliveredPostCleanDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { DeliveredPostCleanDispenseValveReservation } from "../../src/application/tasks/cleaning/delivered-post-clean-dispense-valve-transition.js";
import type { DeliveredPostCleanParallelPumpExecutionRequest } from "../../src/application/tasks/cleaning/clean-parallel-executors.js";
import type { DeliveredPostCleanParallelReservation } from "../../src/application/tasks/cleaning/delivered-post-clean-parallel-transition.js";
import type { CleanParallelFacts } from "../../src/application/tasks/cleaning/clean-parallel-support.js";
import type { SavedPumpObservation } from "../../src/application/tasks/primitives/water-syringe-motion.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "./action-context.js";
import { cleanParallelBinding } from "./clean-parallel-pump.js";
import { dropwiseParent } from "./dropwise-next-portion.js";
import { createDropwisePostCleanDispenseValveInput, dropwisePostCleanDispenseValveRuntime } from "./dropwise-post-clean-dispense-valve.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";

export function createDropwisePostCleanParallelInput(independent = false, completed_intake = false) {
  const input = createDropwisePostCleanDispenseValveInput(completed_intake), valve = DeliveredPostCleanDispenseValveReservation.create(input);
  const [task, device] = valve.reservation.changes;
  const settled = valve.settle({ task: task.replacement, device: device.replacement, now_ms: 35000 },
    waterValveBinding, createWaterValveObservation(valve), fixtureId(7950));
  const result = structuredClone({ ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: 36000,
    execution_identity: { unit_id: cleanParallelBinding.unit_id, operation_id: cleanParallelBinding.operation_id } });
  const snapshot = result.task.value.snapshot, axis = result.device.value.resources.SYRINGE;
  if (axis.position.knowledge !== StateCertainty.Known || axis.board_position.knowledge !== StateCertainty.Known) throw new Error("Known syringe required.");
  Reflect.set(snapshot.actions.post_clean, "syringe_dispense", { delta_steps: -10000, speed_raw: 777 });
  Reflect.set(snapshot.actions.post_clean, "water_dispense", { delta_steps: 7000, speed_raw: 888 });
  Reflect.set(snapshot.bindings, "water_pump", independent ? fixtureId(44) : snapshot.bindings.syringe_clean);
  const { content_hash: _hash, ...content } = snapshot;
  Reflect.set(snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
  Reflect.set(result.device.value.resources, "WATER", { ...axis, resource_version: 2,
    position: { ...axis.position, value: 0 }, board_position: { ...axis.board_position, value: 0 } });
  Reflect.set(result.device.value.capabilities, "WATER", { ...result.device.value.capabilities.SYRINGE });
  Reflect.set(result.device.value.capabilities, "PAR_SYRINGE_WATER", { ...result.device.value.capabilities.SYRINGE });
  const parent = dropwiseParent(result);
  Reflect.set(parent, "dependency_versions", intakeDependencyVersions(result.device, parent.dependency_versions.sources));
  return result;
}

export function createDropwisePostCleanParallelFacts(reservation: Pick<DeliveredPostCleanParallelReservation, "unit">): CleanParallelFacts {
  const unit = reservation.unit;
  const member = (index: 0 | 1) => {
    const command = unit.command.params.members[index];
    return { index, phase: OperationPhase.Terminal, operation: NativeOperation.PumpMove, result_code: TerminalCode.Ok, effect: Effect.Full,
      basis: EvidenceBasis.Software, reason: "NONE", payload: { resource_version: command.params.pump_version + 2,
        requested_steps: command.params.delta_steps, sent_steps: command.params.delta_steps, board_delta: command.params.delta_steps } } as const;
  };
  const members = [member(0), member(1)] as const;
  const saved = (index: number, observation: SavedPumpObservation["fact"]["observation"]): SavedPumpObservation => {
    const event_id = fixtureId(7960 + index);
    return { receipt: { event_id, record_seq: 20 + index, record_hash: "a".repeat(64), segment_id: fixtureId(1002), storage_epoch: 1 }, fact: {
      event_id, operation_id: unit.operation_id, fact_key: `${unit.operation_id}/${index}`, evidence_id: fixtureId(7970 + index),
      originating_service_instance_id: cleanParallelBinding.service_instance_id, originating_communication_generation: cleanParallelBinding.communication_generation,
      observed_communication_generation: cleanParallelBinding.communication_generation, pico_request_id: cleanParallelBinding.pico_request_id,
      observed_at: "1970-01-01T00:00:37.500Z", observation } };
  };
  return { members: [saved(0, { kind: ObservationKind.Member, member: members[0] }), saved(1, { kind: ObservationKind.Member, member: members[1] })],
    group: saved(2, { kind: ObservationKind.Terminal, result: { operation: NativeOperation.Parallel, result_code: TerminalCode.Ok, effect: Effect.Full,
      basis: EvidenceBasis.Software, reason: "NONE", payload: { count: 2, members } } }) };
}

export async function dropwisePostCleanParallelPumpRuntime(options: Readonly<{ at_parallel?: boolean; independent?: boolean }> = {}) {
  const env = await dropwisePostCleanDispenseValveRuntime(true, { water_position: 0, water_source_id: fixtureId(options.independent ? 44 : 43) });
  const request = (): DeliveredPostCleanParallelPumpExecutionRequest => env.request();
  async function toParallel() {
    env.resumeHeartbeat();
    try {
      await env.ping();
      const result = await new DeliveredPostCleanDispenseValveExecutor(env.options).execute(env.request());
      if (result.status !== WaterValveExecutionStatus.Succeeded) throw new Error(`Dropwise post-clean dispense valve failed: ${result.code}`);
    } finally { await env.pauseHeartbeat(); }
  }
  try { if (options.at_parallel !== false) await toParallel(); return { ...env, request, toParallel }; }
  catch (error) { await env.close(); throw error; }
}
