import { waterPreCleanSatisfied, waterSourceId } from "../../../../domain/water-route.js";
import { CleanDriverStatus, PreCleanDriver } from "../../cleaning/index.js";
import { matchesPublishedEntity } from "../../../../domain/published-entity.js";
import { WaterStage } from "../../../../../../contracts/src/action-progress.js";
import { CleanStage, TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { TaskStatus } from "../../../../../../contracts/src/task-state.js";
import type { SimulationInventoryEntity } from "../../../../../../contracts/src/inventory.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { WriteStatus } from "../../../../../../contracts/src/journal.js";
import type { DurableReceipt } from "../../../../../../contracts/src/journal.js";
import type { WaterLifecycleDraft } from "../../../../../../contracts/src/water-lifecycle-commit.js";
import { immutableCopy, sameValue } from "../../../../domain/collections.js";
import { SendAuthorizationMode } from "../../../../ports/device.js";
import { WaterContext } from "./water-context.js";
import {
  WaterExecutionCode as Code, WaterExecutionError, requireWaterExecution as check,
  type WaterExecutionFailureCode, type WaterExecutionRequest, type WaterExecutionResult,
  type WaterExecutorOptions,
} from "./water-execution.js";
import { TransferExecutionStatus as Status } from "../shared/index.js";
import { WaterLifecycleError } from "../../../actions/water/index.js";
import { WaterBatchDecisionKind } from "./water-lifecycle-types.js";
import { beginWaterPreClean, prepareWaterBatchCommit, prepareWaterIntakeCommit, completeWaterTaskCommit } from "./water-lifecycle-draft.js";
import { WaterPositionExecutor } from "./position-executors.js";
import { WaterValveExecutor } from "./valve-executors.js";
import { WaterIntakePumpExecutor } from "./intake-pump-executors.js";
import { runWaterIntakeLift } from "./water-intake-lift-driver.js";
import { WaterDispenseDriver } from "./water-dispense-driver.js";

function sameWaterTaskVersion(current: SimulationTaskEntity, expected: SimulationTaskEntity) {
  return current.entity_id === expected.entity_id && current.version === expected.version && current.value.task_version === expected.value.task_version
    && current.value.progress_seq === expected.value.progress_seq;
}
type WaterProgress = NonNullable<WaterContext["actionProgress"]>;
function sameDispenseProgress(current: WaterProgress, expected: WaterProgress) {
  return current.action_id === expected.action_id && current.action_index === expected.action_index && current.node_id === expected.node_id
    && current.node_index === expected.node_index && current.batch_index === expected.batch_index && current.total_steps === expected.total_steps
    && current.delivered_steps === expected.delivered_steps;
}
type WaitForPumpControl = (task: SimulationTaskEntity) => Promise<void>;
type Sleep = (ms: number) => Promise<void>;
type Session = Readonly<{ request: WaterExecutionRequest; epoch: number; generation: string; wait_for_control?: WaitForPumpControl; sleep?: Sleep }>;
export class WaterDriver {
  private readonly options: WaterExecutorOptions;
  private readonly position: WaterPositionExecutor;
  private readonly valve: WaterValveExecutor;
  private readonly intakePump: WaterIntakePumpExecutor;
  private readonly dispense: WaterDispenseDriver;
  private readonly preClean: PreCleanDriver;
  private active = false;
  private blocked: WaterExecutionFailureCode | null = null;
  private stage: WaterStage | null = null;
  constructor(options: WaterExecutorOptions) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } };
    this.position = new WaterPositionExecutor(this.options); this.valve = new WaterValveExecutor(this.options);
    this.intakePump = new WaterIntakePumpExecutor(this.options); this.dispense = new WaterDispenseDriver(this.options);
    this.preClean = new PreCleanDriver(this.options);
  }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked, stage: this.stage }; }
  async execute(input: WaterExecutionRequest, wait_for_control?: WaitForPumpControl, sleep?: Sleep): Promise<WaterExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.DriverBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.DriverBusy };
    const request = immutableCopy(input); this.active = true;
    try {
      let context: WaterContext;
      try { context = WaterContext.initial(this.options, request); }
      catch (error) { if (error instanceof WaterExecutionError) return { status: Status.Rejected, code: Code.InvalidState }; throw error; }
      const gate = this.options.authorization(), generation = context.device.value.communication_generation;
      check(gate.mode === SendAuthorizationMode.Normal, Code.StorageUnavailable); check(generation !== null, Code.CommunicationGenerationChanged);
      const session = { request, epoch: gate.storage_epoch, generation, ...(wait_for_control && { wait_for_control }), ...(sleep && { sleep }) };
      const next = await this.cleanBeforeWater(context, session);
      return next instanceof WaterContext ? await this.run(next, session) : next;
    } catch (error) { return this.block(error instanceof WaterExecutionError || error instanceof WaterLifecycleError ? error.code : Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private ready(session: Session) {
    const gate = this.options.authorization();
    check(gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === session.epoch, Code.StorageEpochChanged);
    check(this.options.device.snapshot().communication_generation === session.generation, Code.CommunicationGenerationChanged);
  }
  private read(before: WaterContext, session: Session, task_delta?: number, device_delta?: number) {
    this.ready(session); const context = WaterContext.read(this.options, session.request, before.definition);
    check(context.device.value.communication_generation === session.generation, Code.CommunicationGenerationChanged);
    if (task_delta !== undefined) check(context.task.version === before.task.version + task_delta
      && context.task.value.task_version === before.task.value.task_version + task_delta && context.device.version === before.device.version + device_delta!, Code.StateChanged);
    return context;
  }
  private afterDispense(before: WaterContext, session: Session, expected: SimulationTaskEntity) {
    const context = this.read(before, session), { task, actionProgress } = context;
    check(sameWaterTaskVersion(task, expected), Code.StateChanged);
    const progress = expected.value.progress;
    check(progress?.action === ActionType.Water && !progress.completed && progress.stage === WaterStage.Dispense
      && actionProgress?.stage === WaterStage.Dispense, Code.StateChanged);
    check(sameDispenseProgress(actionProgress, progress), Code.StateChanged);
    this.checkDispenseTransfer(before, actionProgress.transfer_progress, progress.transfer_progress);
    return context;
  }
  private checkDispenseTransfer(before: WaterContext, current: WaterProgress["transfer_progress"],
    expected: WaterProgress["transfer_progress"]) {
    check(current?.stage === TransferStage.Done && expected?.stage === TransferStage.Done && current.node_id === expected.node_id
      && current.node_id === before.actionProgress?.transfer_progress?.node_id && current.confirmed_steps === expected.confirmed_steps
      && current.confirmed_steps === current.selected_steps, Code.StateChanged);
  }
  private identity(session: Session) { return { commit_id: this.options.next_id(), operation_id: this.options.next_id(), correlation: session.request.correlation }; }
  private effectRequest(context: WaterContext, session: Session) {
    return { ...context.childRequest(session.request), execution_identity: { unit_id: this.options.next_id(), operation_id: this.options.next_id() },
      reserve_commit_id: this.options.next_id(), settle_commit_id: this.options.next_id() };
  }
  private async publish(context: WaterContext, session: Session, draft: WaterLifecycleDraft, inventory?: SimulationInventoryEntity): Promise<DurableReceipt> {
    this.ready(session); const result = await this.options.store.commit(draft);
    check(result.status === WriteStatus.Durable || result.status === WriteStatus.AlreadyCommitted, Code.LifecycleNotDurable);
    this.ready(session); check(result.receipt.storage_epoch === session.epoch, Code.StorageEpochChanged);
    check(matchesPublishedEntity(this.options.store.readTask(context.task.entity_id), draft.changes[0].replacement)
      && matchesPublishedEntity(this.options.store.readDevice(context.device.entity_id), draft.changes[1]?.replacement ?? context.device), Code.StateChanged);
    if (inventory) check(sameValue(this.options.store.readInventory(inventory.entity_id), inventory), Code.StateChanged);
    return result.receipt;
  }
  private async intake(initial: WaterContext, session: Session): Promise<WaterContext | WaterExecutionResult> {
    const delta = await runWaterIntakeLift({ context: initial, position: this.position, request: this.effectRequest(initial, session) });
    const liftControl = delta.task_delta === 2 ? await this.afterSettlement(initial.task, delta.settlement_receipt, session) : delta.task_delta;
    if (typeof liftControl !== "number") return liftControl;
    let context = this.read(initial, session, liftControl, delta.device_delta);
    const valve = await this.valve.execute(this.effectRequest(context, session)); if ("code" in valve) throw new WaterExecutionError(valve.code);
    const valveControl = await this.afterSettlement(context.task, valve.receipt, session);
    if (typeof valveControl !== "number") return valveControl;
    context = this.read(context, session, valveControl, 2);
    this.stage = WaterStage.Aspirate;
    const pump = await this.intakePump.execute(this.effectRequest(context, session)); if ("code" in pump) throw new WaterExecutionError(pump.code);
    const control = await this.afterSettlement(context.task, pump.receipt, session);
    return typeof control === "number" ? this.read(context, session, control, 2) : control;
  }
  private async afterSettlement(before: SimulationTaskEntity, receipt: DurableReceipt, session: Session) {
    this.ready(session);
    let task = this.options.store.readTask(before.entity_id);
    if (task?.value.status === TaskStatus.Paused) {
      await session.wait_for_control?.(task);
      task = this.options.store.readTask(before.entity_id);
      if (task?.value.status === TaskStatus.Paused) return { status: Status.Paused, task, receipt } as const;
    }
    if (task?.value.status === TaskStatus.Cancelled) return { status: Status.Cancelled, task, receipt } as const;
    this.ready(session);
    return task?.version === before.version + 4 ? 4 : 2;
  }
  private async cleanBeforeWater(initial: WaterContext, session: Session): Promise<WaterContext | WaterExecutionResult> {
    if (!initial.definition.snapshot.actions.water_pre_clean_in_action || initial.actionProgress?.clean_progress?.stage === CleanStage.Done
      || waterPreCleanSatisfied(initial.task.value, initial.device.value)) return initial;
    this.stage = WaterStage.PreClean;
    const node_id = this.options.next_id();
    const { syringe_clean, water_pump } = initial.definition.snapshot.bindings;
    const inventories = [...new Set([syringe_clean, water_pump])].flatMap(id => {
      const inventory = this.options.store.readInventory(id); return inventory ? [inventory] : [];
    });
    const start = beginWaterPreClean({ ...initial, inventories }, { ...this.identity(session), parent_node_id: session.request.identity.node_id, clean_node_id: node_id });
    await this.publish(initial, session, start);
    let version = this.read(initial, session, 1, 0).task.value.task_version;
    const request = { ...session.request, identity: { ...session.request.identity, node_id } };
    for (;;) {
      this.ready(session);
      const result = await this.preClean.execute({ ...request, expected_task_version: version });
      if ("code" in result) throw new WaterExecutionError(result.code);
      if (result.status === CleanDriverStatus.Succeeded) {
        const handoff = await this.preClean.advanceToSource({ ...request, expected_task_version: result.task.value.task_version,
          operation_id: this.options.next_id(), commit_id: this.options.next_id() });
        if ("code" in handoff) throw new WaterExecutionError(handoff.code);
        return this.read(initial, session);
      }
      if (result.status === CleanDriverStatus.Waiting) {
        check(session.sleep !== undefined); await session.sleep(result.remaining_ms);
        version = result.task.value.task_version;
        continue;
      }
      if (result.status === CleanDriverStatus.Cancelled) return { status: Status.Cancelled, task: result.task };
      await session.wait_for_control?.(result.task);
      const current = this.options.store.readTask(request.task_id); check(current !== null);
      if (current.value.status === TaskStatus.Cancelled) return { status: Status.Cancelled, task: current };
      if (current.value.status === TaskStatus.Paused) return { status: Status.Paused, task: current };
      version = current.value.task_version;
    }
  }
  private async run(initial: WaterContext, session: Session): Promise<WaterExecutionResult> {
    let context = initial; this.stage = WaterStage.Inspect;
    for (;;) {
      this.ready(session);
      const identity = { ...this.identity(session), parent_node_id: session.request.identity.node_id, transfer_node_id: this.options.next_id() };
      const batch = prepareWaterBatchCommit(context, identity);
      if (batch.kind === WaterBatchDecisionKind.IntakeRequired) {
        const inventory = this.options.store.readInventory(waterSourceId(context.definition.snapshot)); check(inventory !== null);
        const draft = prepareWaterIntakeCommit({ ...context, inventories: [inventory] }, identity);
        await this.publish(context, session, draft, inventory); context = this.read(context, session, 1, 0); this.stage = WaterStage.Source;
        const intake = await this.intake(context, session);
        if (!(intake instanceof WaterContext)) return intake;
        context = intake;
        continue;
      }
      await this.publish(context, session, batch.draft); context = this.read(context, session, 1, 0); this.stage = WaterStage.Target;
      const result = await this.dispense.execute(context.childRequest(session.request), (before, receipt) => this.afterSettlement(before, receipt, session));
      if ("code" in result) throw new WaterExecutionError(result.code);
      if (!("position_anchor" in result)) return result;
      context = this.afterDispense(context, session, result.task);
      if (context.actionProgress?.delivered_steps !== context.actionProgress?.total_steps) continue;
      const draft = completeWaterTaskCommit(context, { ...this.identity(session), ...result.position_anchor, completion_event_id: this.options.next_id() });
      const receipt = await this.publish(context, session, draft); this.stage = WaterStage.Done;
      return { status: Status.Succeeded, task: structuredClone(draft.changes[0].replacement), receipt: structuredClone(receipt) };
    }
  }
  private block(code: WaterExecutionFailureCode): WaterExecutionResult { this.blocked = code; return { status: Status.Blocked, code }; }
}
