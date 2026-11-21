import { randomUUID } from "node:crypto";
import { DropwisePostCleanIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { DropwisePostCleanIntakeValveReservation } from "../../src/application/tasks/cleaning/dropwise-post-clean-intake-valve-transition.js";
import { DropwisePostCleanIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { DropwisePostCleanIntakePumpReservation } from "../../src/application/tasks/cleaning/dropwise-post-clean-intake-pump-transition.js";
import { DropwisePostCleanWaitExecutor } from "../../src/application/tasks/cleaning/clean-wait-executors.js";
import { DropwisePostCleanDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { DropwisePostCleanDispenseValveReservation } from "../../src/application/tasks/cleaning/dropwise-post-clean-dispense-valve-transition.js";
import { DropwisePostCleanParallelPumpExecutor } from "../../src/application/tasks/cleaning/clean-parallel-executors.js";
import { DropwisePostCleanParallelReservation } from "../../src/application/tasks/cleaning/dropwise-post-clean-parallel-transition.js";
import { prepareDropwisePostCleanCycleCommit } from "../../src/application/tasks/cleaning/dropwise-post-clean-cycle.js";
import { CleanWaitDecisionKind, prepareDropwisePostCleanWait } from "../../src/application/tasks/cleaning/clean-wait.js";
import { CleanWaitStatus } from "../../src/application/tasks/cleaning/clean-wait-executor.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { fixtureId } from "./action-context.js";
import { cleanParallelBinding } from "./clean-parallel-pump.js";
import { dropwiseParent } from "./dropwise-next-portion.js";
import { createDropwisePostCleanParallelInput, createDropwisePostCleanParallelFacts, dropwisePostCleanParallelPumpRuntime } from "./dropwise-post-clean-parallel-pump.js";
import { createWaterPumpObservation, waterPumpBinding } from "./water-pump.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";

type Input = ReturnType<typeof createDropwisePostCleanParallelInput>;
export function dropwisePostCleanCycleIdentity(input: Parameters<typeof dropwiseParent>[0]) {
  const parent = dropwiseParent(input);
  if (!parent.clean_progress) throw new Error("Dropwise post-clean required.");
  return { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent.node_id,
    clean_node_id: parent.clean_progress.node_id, correlation: {} };
}
export function createDropwisePostCleanCycleInput(independent = false): Input {
  const input = createDropwisePostCleanParallelInput(independent), parallel = DropwisePostCleanParallelReservation.create(input);
  const [task, device, inventory] = parallel.reservation.changes;
  const settled = parallel.settle({ task: task.replacement, device: device.replacement, inventory: inventory.replacement, now_ms: 38000 },
    cleanParallelBinding, createDropwisePostCleanParallelFacts(parallel), fixtureId(8200));
  return { ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: 39000,
    inventories: input.inventories.map(entry => entry.entity_id === settled.changes[2].entity_id ? settled.changes[2].replacement : entry) };
}
export function createDropwisePostCleanCycleCandidate(independent = false) {
  const input = createDropwisePostCleanCycleInput(independent);
  return { input, candidate: prepareDropwisePostCleanCycleCommit(input, dropwisePostCleanCycleIdentity(input)) };
}
export function runPureDropwisePostCleanCycle(input: Input) {
  const identity = (id: number) => ({ unit_id: fixtureId(id), operation_id: fixtureId(id + 1) });
  const valveInput = { ...input, execution_identity: identity(8210) }, valve = DropwisePostCleanIntakeValveReservation.create(valveInput);
  const [valveTask, valveDevice] = valve.reservation.changes, valveFact = createWaterValveObservation(valve);
  const selected = valve.settle({ task: valveTask.replacement, device: valveDevice.replacement, now_ms: 40000 },
    { ...waterValveBinding, ...valveInput.execution_identity }, { ...valveFact, receipt: { ...valveFact.receipt, event_id: fixtureId(8212) },
      fact: { ...valveFact.fact, event_id: fixtureId(8212), evidence_id: fixtureId(8213), observed_at: "1970-01-01T00:00:40.000Z" } }, fixtureId(8214));
  const pumpInput = { ...input, task: selected.changes[0].replacement, device: selected.changes[1].replacement, now_ms: 41000, execution_identity: identity(8220) };
  const pump = DropwisePostCleanIntakePumpReservation.create(pumpInput), [pumpTask, pumpDevice, pumpInventory] = pump.reservation.changes;
  const pumpFact = createWaterPumpObservation(pump);
  const filled = pump.settle({ task: pumpTask.replacement, device: pumpDevice.replacement, inventory: pumpInventory.replacement, now_ms: 42000 },
    { ...waterPumpBinding, ...pumpInput.execution_identity }, { ...pumpFact, receipt: { ...pumpFact.receipt, event_id: fixtureId(8222) },
      fact: { ...pumpFact.fact, event_id: fixtureId(8222), evidence_id: fixtureId(8223), observed_at: "1970-01-01T00:00:42.000Z" } }, fixtureId(8224));
  const filledInput = { ...pumpInput, task: filled.changes[0].replacement, device: filled.changes[1].replacement,
    inventories: input.inventories.map(entry => entry.entity_id === filled.changes[2].entity_id ? filled.changes[2].replacement : entry) };
  const deadline = dropwiseParent(filledInput).clean_progress?.deadline_at;
  if (!deadline) throw new Error("Saved pure post-clean deadline required.");
  const waiting = prepareDropwisePostCleanWait({ ...filledInput, now_ms: Date.parse(deadline) - 1 }, fixtureId(8230), { operation_id: fixtureId(8231) });
  const decision = prepareDropwisePostCleanWait({ ...filledInput, now_ms: Date.parse(deadline) }, fixtureId(8232), { operation_id: fixtureId(8233) });
  if (decision.kind !== CleanWaitDecisionKind.Advance) throw new Error("Due pure post-clean wait required.");
  const dispenseInput = { ...filledInput, task: decision.draft.changes[0].replacement, now_ms: 43000, execution_identity: identity(8240) };
  const dispense = DropwisePostCleanDispenseValveReservation.create(dispenseInput), [dispenseTask, dispenseDevice] = dispense.reservation.changes;
  const dispenseFact = createWaterValveObservation(dispense);
  const ready = dispense.settle({ task: dispenseTask.replacement, device: dispenseDevice.replacement, now_ms: 44000 },
    { ...waterValveBinding, ...dispenseInput.execution_identity }, { ...dispenseFact, receipt: { ...dispenseFact.receipt, event_id: fixtureId(8242) },
      fact: { ...dispenseFact.fact, event_id: fixtureId(8242), evidence_id: fixtureId(8243), observed_at: "1970-01-01T00:00:44.000Z" } }, fixtureId(8244));
  const parallelInput = { ...dispenseInput, task: ready.changes[0].replacement, device: ready.changes[1].replacement, now_ms: 45000, execution_identity: identity(8250) };
  const parallel = DropwisePostCleanParallelReservation.create(parallelInput), [task, device, inventory] = parallel.reservation.changes;
  const facts = structuredClone(createDropwisePostCleanParallelFacts(parallel));
  for (const [index, saved] of [...facts.members, facts.group].entries()) {
    Reflect.set(saved.receipt, "event_id", fixtureId(8260 + index));
    Object.assign(saved.fact, { event_id: fixtureId(8260 + index), evidence_id: fixtureId(8270 + index), observed_at: "1970-01-01T00:00:46.000Z" });
  }
  const settled = parallel.settle({ task: task.replacement, device: device.replacement, inventory: inventory.replacement, now_ms: 46000 },
    { ...cleanParallelBinding, ...parallelInput.execution_identity }, facts, fixtureId(8280));
  const after = { ...parallelInput, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: 47000,
    inventories: parallelInput.inventories.map(entry => entry.entity_id === settled.changes[2].entity_id ? settled.changes[2].replacement : entry) };
  return { pumpInput, filledInput, waiting, parallelInput, parallel, after };
}
export async function dropwisePostCleanCycleRuntime(independent = false) {
  const env = await dropwisePostCleanParallelPumpRuntime({ independent });
  const cycleInput = () => ({ ...env.current(), inventories: env.inventories() });
  const cycleCandidate = () => prepareDropwisePostCleanCycleCommit(cycleInput(), dropwisePostCleanCycleIdentity(env.current()));
  async function runCycle() {
    env.resumeHeartbeat();
    try {
      await env.ping();
      const valve = await new DropwisePostCleanIntakeValveExecutor(env.options).execute(env.request());
      if (valve.status !== WaterValveExecutionStatus.Succeeded) throw new Error(`Post-clean intake valve failed: ${JSON.stringify(valve)}`);
      await env.ping();
      const pump = await new DropwisePostCleanIntakePumpExecutor(env.options).execute(env.request());
      if (pump.status !== WaterPumpExecutionStatus.Succeeded) throw new Error(`Post-clean intake failed: ${JSON.stringify(pump)}`);
      const deadline = dropwiseParent(env.current()).clean_progress?.deadline_at;
      if (!deadline) throw new Error("Saved runtime post-clean deadline required.");
      env.setNow(Date.parse(deadline));
      const wait = await new DropwisePostCleanWaitExecutor(env.options).execute(env.advanceRequest());
      if (wait.status !== CleanWaitStatus.Succeeded) throw new Error(`Post-clean wait failed: ${JSON.stringify(wait)}`);
      await env.ping();
      const dispense = await new DropwisePostCleanDispenseValveExecutor(env.options).execute(env.request());
      if (dispense.status !== WaterValveExecutionStatus.Succeeded) throw new Error(`Post-clean dispense valve failed: ${JSON.stringify(dispense)}`);
      await env.ping();
      const parallel = await new DropwisePostCleanParallelPumpExecutor(env.options).execute(env.request());
      if (parallel.status !== WaterPumpExecutionStatus.Succeeded) throw new Error(`Post-clean parallel failed: ${JSON.stringify(parallel)}`);
    } finally { await env.pauseHeartbeat(); }
  }
  try {
    env.resumeHeartbeat();
    try {
      await env.ping();
      const result = await new DropwisePostCleanParallelPumpExecutor(env.options).execute(env.request());
      if (result.status !== WaterPumpExecutionStatus.Succeeded) throw new Error(`First post-clean parallel failed: ${JSON.stringify(result)}`);
    } finally { await env.pauseHeartbeat(); }
    return { ...env, cycleInput, cycleCandidate, runCycle };
  } catch (error) { await env.close(); throw error; }
}
