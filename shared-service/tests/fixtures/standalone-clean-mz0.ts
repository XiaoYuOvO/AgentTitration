import { randomUUID } from "node:crypto";
import { DeviceResource } from "../../../contracts/src/device.js";
import { CounterSource } from "../../../contracts/src/device-results.js";
import { PhysicalBasis, PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { parallelPumpDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { createActionContext, fixtureId } from "./action-context.js";
import { waterPositionRuntime } from "./water-position-runtime.js";

function declare(value: unknown): void {
  if (value === null || typeof value !== "object") return;
  if ("basis" in value && value.basis !== null) Reflect.set(value, "basis", PhysicalBasis.OperatorDeclared);
  if ("evidence_ids" in value) Reflect.set(value, "evidence_ids", [fixtureId(205)]);
  for (const child of Object.values(value)) declare(child);
}
export async function standaloneCleanMz0Runtime(original: ActionContext) {
  const seed = structuredClone(original); declare(seed.device.value); for (const inventory of seed.inventories) declare(inventory.value);
  Reflect.set(seed.device, "version", 1); Reflect.set(seed.task, "version", 1);
  Reflect.set(seed.task.value, "task_version", 1); Reflect.set(seed.task.value, "progress_seq", 0);
  for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Syringe, DeviceResource.Water] as const) {
    const state = seed.device.value.resources[resource];
    if (state.position.knowledge !== PhysicalKnowledge.Known) throw new Error("Declared reference position required.");
    Reflect.set(state, "resource_version", 2); Reflect.set(state, "board_position", { ...state.position, value: 0 });
    Reflect.set(state, "counter_source", CounterSource.Command);
  }
  Reflect.set(seed.device.value.resources.Z, "stopped", createActionContext().device.value.resources.Z.stopped);
  for (const inventory of seed.inventories) Reflect.set(inventory, "version", 1);
  const progress = seed.task.value.progress; if (progress?.action !== ActionType.Clean) throw new Error("Standalone lift required.");
  const sources = progress.dependency_versions.sources.map(source => ({ ...source, inventory_version: 1 }));
  Reflect.set(progress, "dependency_versions", parallelPumpDependencyVersions(seed.device, sources));
  const env = await waterPositionRuntime(true, { z: 0, prepare_valve: true, syringe_position: 0, water_position: 18000 }, seed);
  function cursor() {
    const task = env.current().task, current = task.value.progress;
    if (current?.action !== ActionType.Clean) throw new Error("Standalone lift required.");
    return { task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: current.action_id, action_index: current.action_index, node_id: current.node_id } };
  }
  const request = () => ({ ...cursor(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
  const advanceRequest = () => ({ ...cursor(), commit_id: randomUUID(), operation_id: randomUUID(), correlation: {} });
  return { ...env, request, advanceRequest };
}
