import { describe, expect, it, vi } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import { DropwiseLifecycleOperation } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { EffectCommitPhase, SimulationEffectOperation } from "../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { PumpContextErrorCode } from "../../src/application/actions/water-pump-context.js";
import { DropwiseDriver } from "../../src/application/tasks/transfer/dropwise-driver.js";
import { DropwiseExecutionCode as Code, DropwiseExecutionStatus as Status } from "../../src/application/tasks/transfer/dropwise-execution.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { fixtureId } from "../fixtures/action-context.js";
import { dropwiseDriverRuntime } from "../fixtures/dropwise-driver.js";
import { dropwiseParent as parent } from "../fixtures/dropwise-next-portion.js";

async function setup(independent = false, following_wait = false) {
  return dropwiseDriverRuntime({ empty: true, post_count: 2, water_position: 0,
    water_source_id: fixtureId(independent ? 44 : 43), following_wait });
}
type Runtime = Awaited<ReturnType<typeof setup>>;
function records(env: Runtime) { return env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line)); }
function taskRecords(env: Runtime) { return records(env).filter(record => record.correlation.task_id === env.input.task.entity_id); }
function intents(env: Runtime) { return taskRecords(env).filter(record => record.event_type === JournalEventType.SendIntent); }
function lifecycle(env: Runtime, operation: DropwiseLifecycleOperation) {
  return taskRecords(env).filter(record => record.event_type === JournalEventType.DropwiseLifecycleCommitted && record.payload.operation === operation);
}
function views(env: Runtime) { const { task, device } = env.current(); return { task, device, inventories: env.inventories() }; }
function replay(env: Runtime) {
  const source = new SimulationJournalReplay(2), current = views(env);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  expect(source.readTask(current.task.entity_id)).toEqual(current.task); expect(source.readDevice(current.device.entity_id)).toEqual(current.device);
  for (const inventory of current.inventories) expect(source.readInventory(inventory.entity_id)).toEqual(inventory);
}
async function execute(env: Runtime, actor = env.actor) { await env.ping(); return actor.execute(env.currentRequest()); }
async function finish(env: Runtime, actor: DropwiseDriver) {
  let result = await execute(env, actor), waits = 0;
  while (result.status === Status.Waiting) {
    expect(++waits).toBeLessThanOrEqual(11); env.setNow(Date.parse(result.deadline_at)); result = await execute(env, actor);
  }
  return result;
}

describe("完整滴加父驱动装配正次数后置清洗", () => {
  it.each([false, true])("Accepted空内容实际补23步、10份、2次清洗，独立来源及后续Wait=%s", async independent => {
    const following_wait = independent, env = await setup(independent, following_wait); let actor = env.actor;
    try {
      const before = views(env), clean_id = before.task.value.snapshot.bindings.syringe_clean, water_id = before.task.value.snapshot.bindings.water_pump;
      expect(before.task.value).toMatchObject({ status: TaskStatus.Accepted, progress: null });
      expect(before.device.value.resources.SYRINGE.position.value).toBe(0); expect(before.device.value.resources.WATER.position.value).toBe(0);
      expect(before.device.value.capabilities.WATER).toMatchObject({ knowledge: StateCertainty.Known, value: true });
      expect(before.device.value.capabilities.PAR_SYRINGE_WATER).toMatchObject({ knowledge: StateCertainty.Known, value: true });
      expect(before.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
      const started = env.options.now(); let result = await execute(env, actor), portion_waits = 0, clean_waits = 0;
      while (result.status === Status.Waiting) {
        const progress = parent(env.current());
        expect(progress.completed).toBe(false); expect(lifecycle(env, DropwiseLifecycleOperation.Complete)).toHaveLength(0);
        if (progress.stage === DropwiseStage.PostClean) {
          expect(++clean_waits).toBeLessThanOrEqual(2);
          expect(progress).toMatchObject({ node_id: env.request.identity.node_id, delivered_steps: "23", portion_index: 9,
            clean_progress: { stage: CleanStage.Settle, cycle_index: clean_waits - 1, cycle_count: 2, deadline_at: result.deadline_at, pending_unit_id: null } });
          expect(progress.clean_progress?.node_id).not.toBe(env.request.identity.node_id);
          await env.ping(); await env.pauseHeartbeat(); env.setNow(Date.parse(result.deadline_at) - 1);
          const waiting = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit"), commit = vi.spyOn(env.writer, "commit");
          expect(await actor.execute(env.currentRequest())).toMatchObject({ status: Status.Waiting, task: waiting.task, deadline_at: result.deadline_at, remaining_ms: 1 });
          if (clean_waits === 1) actor = new DropwiseDriver(env.options);
          expect(await actor.execute(env.currentRequest())).toMatchObject({ status: Status.Waiting, task: waiting.task, deadline_at: result.deadline_at, remaining_ms: 1 });
          expect(actor.status()).toMatchObject({ active: false, blocked: false, stage: DropwiseStage.PostClean, deadline_at: result.deadline_at });
          expect(views(env)).toEqual(waiting); expect(env.files.bytes.equals(bytes)).toBe(true);
          expect(submit).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled(); submit.mockRestore(); commit.mockRestore();
          env.resumeHeartbeat();
        } else { expect(progress.stage).toBe(DropwiseStage.Dispense); expect(++portion_waits).toBeLessThanOrEqual(9); }
        env.setNow(Date.parse(result.deadline_at)); result = await execute(env, actor);
      }
      expect(portion_waits).toBe(9); expect(clean_waits).toBe(2); expect(result.status).toBe(Status.Succeeded);
      if (result.status !== Status.Succeeded) throw new Error(JSON.stringify(result));
      await env.ping(); await env.pauseHeartbeat(); const after = views(env), complete = lifecycle(env, DropwiseLifecycleOperation.Complete);
      expect(result.task).toEqual(after.task); expect(complete).toHaveLength(1);
      expect(after.task.value).toMatchObject({ status: following_wait ? TaskStatus.Running : TaskStatus.Succeeded, action_index: following_wait ? 1 : 0,
        inflight_unit: null, budgets: [{ budget_nl: "575", used_steps: "23", reserved_steps: "0" }] });
      if (following_wait) expect(after.task.value).toMatchObject({ progress: null, finished_at: null });
      else expect(after.task.value).toMatchObject({ finished_at: new Date(env.options.now()).toISOString(), progress: { stage: DropwiseStage.Done, completed: true } });
      expect(env.options.now()).toBeGreaterThan(started + 9 * after.task.value.snapshot.actions.dropwise_interval_ms);
      expect(actor.status()).toMatchObject({ active: false, blocked: false, stage: DropwiseStage.Done, deadline_at: null });
      expect(complete[0].event_id).toBe(result.receipt.event_id); expect(complete[0].payload.completion_event_id).toBe(result.receipt.event_id);
      expect(complete[0].payload.action_result).toMatchObject({ evidence_ids: [result.receipt.event_id], progress: { action: ActionType.Dropwise, completed: true,
        stage: DropwiseStage.Done, delivered_steps: "23", portion_index: 9, portion_delivered_steps: "3", clean_progress: { stage: CleanStage.Done, cycle_index: 1, cycle_count: 2 } } });
      expect(complete[0].payload.action_result.progress.dependency_versions.sources).toHaveLength(independent ? 2 : 1);
      const log = taskRecords(env), commands = intents(env), pumps = commands.filter(record => record.payload.command.operation === NativeOperation.PumpMove),
        positive = pumps.filter(record => record.payload.command.params.delta_steps > 0).map(record => record.payload.command.params.delta_steps),
        negative = pumps.filter(record => record.payload.command.params.delta_steps < 0).map(record => record.payload.command.params.delta_steps);
      expect(positive).toEqual([23, 200000, 200000]); expect(negative).toEqual([-2, -2, -2, -3, -2, -2, -3, -2, -2, -3]);
      expect(-negative.reduce((sum, steps) => sum + steps, 0)).toBe(23);
      const portions = log.filter(record => record.event_type === JournalEventType.EffectCommitted && record.payload.operation === SimulationEffectOperation.Pump
        && record.payload.phase === EffectCommitPhase.Settle).map(record => record.payload.changes[0].replacement.value.progress.portion_index);
      expect(portions).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(lifecycle(env, DropwiseLifecycleOperation.PrepareIntake)).toHaveLength(1);
      expect(lifecycle(env, DropwiseLifecycleOperation.ContinuePostClean)).toHaveLength(1);
      const batch = lifecycle(env, DropwiseLifecycleOperation.FinishBatch).at(-1);
      expect(batch.payload.clean_node_id).toBe(complete[0].payload.action_result.progress.clean_progress.node_id);
      expect(batch.payload.clean_node_id).not.toBe(env.request.identity.node_id);
      const pars = commands.filter(record => record.payload.command.operation === NativeOperation.Parallel); expect(pars).toHaveLength(2);
      for (const par of pars) {
        expect(par.payload.command.params.members.map((member: { params: { delta_steps: number } }) => member.params.delta_steps)).toEqual([-200000, 100000]);
        const facts = log.filter(record => record.event_type === JournalEventType.DeviceObservation && record.payload.operation_id === par.payload.operation_id);
        expect(facts.map(record => record.payload.observation.kind)).toEqual([ObservationKind.Member, ObservationKind.Member, ObservationKind.Terminal]);
        expect(new Set(facts.map(record => record.event_id)).size).toBe(3);
      }
      expect(commands.at(-1).payload.command.operation).toBe(NativeOperation.MoveZ);
      expect(commands.at(-1).record_seq).toBeLessThan(complete[0].record_seq);
      expect(after.device.value.resources.Z.position).toMatchObject({ knowledge: StateCertainty.Known, value: 0 });
      expect(after.device.value.resources.SYRINGE.position.value).toBe(0); expect(after.device.value.resources.WATER.position.value).toBe(200000);
      expect(after.device.value.liquid_path.syringe_contents.value?.volume_nl).toEqual({ numerator: "0", denominator: "1" });
      expect(after.device.value.liquid_path.last_completed_action).toEqual({ action: ActionType.Dropwise, action_id: env.request.identity.action_id, event_id: result.receipt.event_id });
      expect(env.writer.readInventory(fixtureId(41))?.value).toMatchObject({ remaining: { numerator: "9999425", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      expect(env.writer.readInventory(clean_id)?.value).toMatchObject({ remaining: { numerator: independent ? "90000000" : "86500000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      if (independent) expect(env.writer.readInventory(water_id)?.value).toMatchObject({ remaining: { numerator: "96500000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      for (const inventory of env.initial_inventories) if (![fixtureId(41), clean_id, water_id].includes(inventory.entity_id)) expect(env.writer.readInventory(inventory.entity_id)).toEqual(inventory);
      replay(env);
    } finally { await env.close(); }
  }, 180000);

  it("UNKNOWN清洗PAR保留原预留与未知WATER，父驱动保留原错误并阻止循环、抬针和Complete", async () => {
    const env = await setup(true);
    try {
      const actor = new DropwiseDriver({ ...env.options, recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy), recordObservation(evidence, correlation) {
        const observation = evidence.observation;
        if (observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.Parallel && observation.result.result_code !== TerminalCode.Rejected)
          return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: { ...observation.result,
            result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown } } }, correlation);
        return env.policy.recordObservation(evidence, correlation);
      } } });
      expect(await finish(env, actor)).toMatchObject({ status: Status.Blocked, code: PumpContextErrorCode.InvalidFact }); await env.ping(); await env.pauseHeartbeat();
      expect(env.current().task.value).toMatchObject({ status: TaskStatus.Running, inflight_unit: { operation_id: expect.any(String) },
        budgets: [{ used_steps: "23", reserved_steps: "0" }], progress: { stage: DropwiseStage.PostClean, completed: false, delivered_steps: "23",
          pending_unit_id: expect.any(String), clean_progress: { stage: CleanStage.ParallelDispense, cycle_index: 0, pending_unit_id: expect.any(String) } } });
      expect(env.current().device.value.resources.WATER.position.knowledge).toBe(StateCertainty.Unknown);
      expect(env.writer.readInventory(env.current().task.value.snapshot.bindings.water_pump)?.value).toMatchObject({ remaining: { numerator: "100000000", denominator: "1" }, reserved: { numerator: "1750000", denominator: "1" } });
      expect(env.writer.readInventory(env.current().task.value.snapshot.bindings.syringe_clean)?.value).toMatchObject({ remaining: { numerator: "95000000", denominator: "1" }, reserved: { numerator: "0", denominator: "1" } });
      expect(intents(env).filter(record => record.payload.command.operation === NativeOperation.Parallel)).toHaveLength(1);
      expect(intents(env).at(-1).payload.command.operation).toBe(NativeOperation.Parallel);
      expect(lifecycle(env, DropwiseLifecycleOperation.ContinuePostClean)).toHaveLength(0); expect(lifecycle(env, DropwiseLifecycleOperation.Complete)).toHaveLength(0);
      expect(taskRecords(env).some(record => record.event_type === JournalEventType.DeviceObservation && record.payload.observation.kind === ObservationKind.Terminal
        && record.payload.observation.result.operation === NativeOperation.Parallel && record.payload.observation.result.result_code === TerminalCode.Unknown)).toBe(true);
      const before = views(env), bytes = Buffer.from(env.files.bytes), submit = vi.spyOn(env.port, "submit");
      expect(await actor.execute(env.currentRequest())).toMatchObject({ status: Status.Blocked, code: Code.DriverBlocked });
      expect(actor.status()).toMatchObject({ active: false, blocked: true, code: PumpContextErrorCode.InvalidFact });
      expect(views(env)).toEqual(before); expect(env.files.bytes.equals(bytes)).toBe(true); expect(submit).not.toHaveBeenCalled(); replay(env);
    } finally { await env.close(); }
  }, 180000);
});
