import { ValidatedTaskDefinition } from "../domain/validated-task.js";
import { UvExecutionStatus } from "./tasks/actions/uv-task-executor.js";
import { UvTransitionError, UvTransitionErrorCode } from "./tasks/actions/uv-task-types.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { Plan } from "../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import type { RequestContext } from "../../../contracts/src/runtime.js";
import type { SimulationBusinessPort } from "../ports/storage.js";
import type { SerialCoordinator } from "../ports/admission.js";
import { ServiceWaitRun } from "./service-wait-run.js";
import type { LocalTaskFailureCode } from "./tasks/actions/local-task-runner.js";
import type { UvExecutionFailureCode } from "./tasks/actions/uv-task-executor.js";
import { buildResourceTaskAcceptance } from "./tasks/core/task-acceptance.js";
import { reserveUvTask } from "./tasks/actions/uv-task-reserve.js";
import type { ServiceApplicationOptions } from "./service-application.js";
import type { WaterExecutionFailureCode } from "./tasks/transfer/water-execution.js";
import { prepareWaterBatchCommit, prepareWaterIntakeCommit } from "./tasks/transfer/water-lifecycle-draft.js";
import { WaterBatchDecisionKind, WaterLifecycleError, WaterLifecycleErrorCode } from "./tasks/transfer/water-lifecycle-types.js";
import { AddExecutionCode, AddExecutionStatus } from "./tasks/transfer/add-execution.js";
import type { AddExecutionFailure } from "./tasks/transfer/add-execution.js";
import { AddIntakeError, AddIntakeErrorCode } from "./tasks/transfer/add-intake-context.js";
import { ShakeDriverCode, ShakeDriverStatus } from "./tasks/actions/shake-driver-execution.js";
import type { ShakeDriverFailure } from "./tasks/actions/shake-driver-execution.js";
import { sameValue } from "../domain/collections.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { StandaloneCleanError } from "./actions/standalone-clean-context.js";
import { CleanDriverStatus, CleanDriverCode } from "./tasks/cleaning/clean-driver-execution.js";
import type { CleanDriverFailure } from "./tasks/cleaning/clean-driver-execution.js";
import { completeStandaloneCleanTaskCommit } from "./tasks/cleaning/standalone-clean-completion.js";
import { shakePositionPolicy, standaloneCleanPositionPolicy } from "./tasks/primitives/position-execution-policy.js";
import { WaterPositionError, WaterPositionErrorCode } from "./tasks/primitives/position-transition-support.js";
import { prepareAddInspectionCommit } from "./tasks/transfer/add-inspection-commit.js";
import { DropwiseExecutionCode, DropwiseExecutionStatus } from "./tasks/transfer/dropwise-execution.js";
import type { DropwiseExecutionFailure } from "./tasks/transfer/dropwise-execution.js";
import { DropwiseIntakeError, DropwiseIntakeErrorCode } from "./tasks/transfer/dropwise-intake-context.js";
import { prepareDropwiseInspectionCommit } from "./tasks/transfer/dropwise-inspection-commit.js";
import { StartupDriverCode, StartupDriverStatus } from "./tasks/actions/startup-driver-execution.js";
import type { StartupDriverFailure } from "./tasks/actions/startup-driver-execution.js";
import { StartupArmError, StartupArmErrorCode, StartupArmReservation } from "./tasks/actions/startup-arm-transition.js";
import { prepareStartupInspectionCommit } from "./tasks/actions/startup-inspection-commit.js";
import { TitrationInspectionError } from "./actions/titration-inspection-context.js";
import { TitrationFinishStatus } from "./tasks/titration/titration-finish-driver.js";
import { prepareTitrationInspectionCommit } from "./tasks/titration/titration-inspection-commit.js";
import { TitrationDoseStatus } from "./tasks/titration/titration-dose-driver.js";
import { TitrationRunStatus } from "./tasks/titration/titration-run-driver.js";
import type { TitrationRunResult } from "./tasks/titration/titration-run-driver.js";
import { TitrationStartStatus } from "./tasks/titration/titration-start-driver.js";

export type PreparedTaskData = Readonly<{
  definition: ValidatedTaskDefinition; draft: ReturnType<typeof buildResourceTaskAcceptance>; node_ids: readonly string[];
}>;
export enum ServiceAddTaskCode { TaskPaused = "task_paused" }
export enum ServiceCleanTaskCode { CompletionNotDurable = "clean_completion_not_durable" }
export enum ServiceDropwiseTaskCode { TaskPaused = "task_paused" }
export enum ServiceStartTaskCode { TaskPaused = "task_paused" }
export enum ServiceTitrationTaskCode { TaskPaused = "task_paused" }
export function titrationTaskOutcome(result: TitrationRunResult) {
  if ("code" in result) return result.code;
  if (result.status === TitrationFinishStatus.Completed || result.status === TitrationStartStatus.Cancelled
    || result.status === TitrationFinishStatus.Cancelled
    || (result.status === TitrationRunStatus.ControlInterrupted && result.task_status === TaskStatus.Cancelled)) return null;
  return ServiceTitrationTaskCode.TaskPaused;
}
type TitrationFailure = Extract<TitrationRunResult, { status: TitrationStartStatus.Rejected | TitrationStartStatus.Blocked
  | TitrationDoseStatus.Rejected | TitrationDoseStatus.Blocked | TitrationFinishStatus.Blocked | TitrationRunStatus.Blocked }>;
export type ServiceTaskFailureCode = ServiceSequenceCode | TitrationFailure["code"] | ServiceTitrationTaskCode | LocalTaskFailureCode | UvExecutionFailureCode | WaterExecutionFailureCode | AddExecutionFailure | ServiceAddTaskCode | ShakeDriverFailure | CleanDriverFailure | ServiceCleanTaskCode | DropwiseExecutionFailure | ServiceDropwiseTaskCode | StartupDriverFailure | ServiceStartTaskCode;
type BindWaitStep = (runner: ServiceWaitRun | null) => void;
export type SequenceStep = (store: SimulationBusinessPort, serial: SerialCoordinator, bindWaitStep: BindWaitStep) => Promise<ServiceTaskFailureCode | null>;
export type PreparedServiceTask = PreparedTaskData & Readonly<{
  wait?: ServiceWaitRun;
  drive: SequenceStep;
}>;
export function prepareTask(options: ServiceApplicationOptions, context: RequestContext, submitted_plan: Plan): PreparedTaskData {
  const fixed = options.resources(), task_id = options.uuid(), action_ids = submitted_plan.move_list.map(() => options.uuid());
  const correlation = { purpose: context.principal.purpose, session_id: context.principal.session_id,
    request_id: context.request_id.toLowerCase(), task_id, operation_id: options.uuid() };
  const draft = buildResourceTaskAcceptance({ submitted_plan, ...fixed,
    context: { task_id, action_ids, commit_id: options.uuid(), now_ms: options.clock.now(), correlation } });
  return { draft, definition: ValidatedTaskDefinition.create(draft.changes[0].replacement)!, node_ids: action_ids.map(() => options.uuid()) };
}
export type PreparedAction = Pick<PreparedServiceTask, "wait" | "drive">;
abstract class ServiceActionDriver {
  abstract available(options: ServiceApplicationOptions): boolean;
  abstract prepare(options: ServiceApplicationOptions, prepared: PreparedTaskData, task: SimulationTaskEntity): PreparedAction;
}
class WaitServiceTaskDriver extends ServiceActionDriver {
  override available() { return true; }
  override prepare(options: ServiceApplicationOptions, prepared: PreparedTaskData, task: SimulationTaskEntity): PreparedAction {
    const wait = new ServiceWaitRun(options, task, prepared.node_ids, prepared.draft.correlation);
    return { wait, drive: async (_store, serial, bind) => {
      bind(wait);
      try { return await wait.drive(serial); } finally { bind(null); }
    } };
  }
}
class UvServiceTaskDriver extends ServiceActionDriver {
  override available(options: ServiceApplicationOptions) { return options.uv_factory !== undefined; }
  override prepare(options: ServiceApplicationOptions, prepared: PreparedTaskData, task: SimulationTaskEntity): PreparedAction {
    const factory = options.uv_factory;
    if (!factory) throw new UvTransitionError(UvTransitionErrorCode.PreconditionFailed);
    const execution_identity = { unit_id: options.uuid(), operation_id: options.uuid(), pause_id: options.uuid() };
    const identity = { action_id: task.value.action_ids[task.value.action_index]!, action_index: task.value.action_index, node_id: prepared.node_ids[task.value.action_index]! };
    reserveUvTask({ ...options.context(task), task, now_ms: options.clock.now(), execution_identity }, identity);
    const request = { task_id: task.entity_id, identity, execution_identity, reserve_commit_id: options.uuid(),
      settle_commit_id: options.uuid(), correlation: prepared.draft.correlation };
    return { drive: async (_store, serial) => {
      const result = await factory({ store: options.store, serial, snapshot: task.value.snapshot }).execute(request);
      return result.status === UvExecutionStatus.Succeeded ? null : result.code;
    } };
  }
}
function waterAction(options: ServiceApplicationOptions, prepared: PreparedTaskData, task: SimulationTaskEntity) {
  const factory = options.water_factory;
  if (!factory) throw new WaterLifecycleError(WaterLifecycleErrorCode.PreconditionFailed);
  const { action_index, action_ids, task_version } = task.value;
  const node_id = prepared.node_ids[action_index]!, correlation = prepared.draft.correlation;
  const input = { ...options.context(task), task, now_ms: options.clock.now() };
  const identity = { commit_id: options.uuid(), operation_id: options.uuid(), parent_node_id: node_id, transfer_node_id: options.uuid(), correlation };
  if (prepareWaterBatchCommit(input, identity).kind === WaterBatchDecisionKind.IntakeRequired) prepareWaterIntakeCommit(input, identity);
  return async (store: SimulationBusinessPort) => {
    const result = await factory({ store, snapshot: task.value.snapshot }).execute({ task_id: task.entity_id, expected_task_version: task_version,
      identity: { action_id: action_ids[action_index]!, action_index, node_id }, correlation }, options.wait_for_device_control);
    return "code" in result ? result.code : null;
  };
}
class WaterServiceTaskDriver extends ServiceActionDriver {
  override available(options: ServiceApplicationOptions) { return options.water_factory !== undefined; }
  override prepare(options: ServiceApplicationOptions, prepared: PreparedTaskData, task: SimulationTaskEntity): PreparedAction {
    const water = waterAction(options, prepared, task);
    return { drive: water };
  }
}
export enum ServiceSequenceCode { InvalidHandoff = "invalid_handoff" }
class AddServiceTaskDriver extends ServiceActionDriver {
  override available(options: ServiceApplicationOptions) { return options.add_factory !== undefined; }
  override prepare(options: ServiceApplicationOptions, prepared: PreparedTaskData, task: SimulationTaskEntity): PreparedAction {
    const factory = options.add_factory;
    if (!factory) throw new AddIntakeError(AddIntakeErrorCode.PreconditionFailed);
    const request = { task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: task.value.action_ids[task.value.action_index]!, action_index: task.value.action_index, node_id: prepared.node_ids[task.value.action_index]! }, correlation: prepared.draft.correlation };
    const inspection = prepareAddInspectionCommit({ ...options.context(task), task, now_ms: options.clock.now() },
      { commit_id: options.uuid(), operation_id: options.uuid(), parent_node_id: request.identity.node_id, clean_node_id: options.uuid(), pause_id: options.uuid(), correlation: prepared.draft.correlation });
    const current = inspection.changes[0].replacement.value;
    if (current.status === TaskStatus.Paused)
      throw new AddIntakeError(AddIntakeErrorCode.PreconditionFailed);
    return { drive: async store => {
      const actor = factory({ store, snapshot: task.value.snapshot });
      while (!options.shutdown_signal?.aborted) {
        const published = store.readTask(task.entity_id);
        if (published === null) return AddExecutionCode.InvalidState;
        if (published.value.status === TaskStatus.Cancelled) return null;
        const result = await actor.execute({ ...request, expected_task_version: published.value.task_version }, options.wait_for_device_control);
        if (result.status === AddExecutionStatus.Succeeded || result.status === AddExecutionStatus.Cancelled) return null;
        if (result.status === AddExecutionStatus.Paused) return ServiceAddTaskCode.TaskPaused;
        if (result.status === AddExecutionStatus.BoundaryPaused) {
          if (!options.wait_for_device_control) return AddExecutionCode.InvalidState;
          await options.wait_for_device_control(result.task);
          continue;
        }
        if ("code" in result) return result.code;
        if (result.status === AddExecutionStatus.Waiting) {
          const delay = Date.parse(result.deadline_at) - options.clock.now();
          if (delay > 0) await options.clock.sleep(delay);
        }
      }
      return null;
    } };
  }
}
class DropwiseServiceTaskDriver extends ServiceActionDriver {
  override available(options: ServiceApplicationOptions) { return options.dropwise_factory !== undefined; }
  override prepare(options: ServiceApplicationOptions, prepared: PreparedTaskData, task: SimulationTaskEntity): PreparedAction {
    const factory = options.dropwise_factory;
    if (!factory) throw new DropwiseIntakeError(DropwiseIntakeErrorCode.PreconditionFailed);
    const request = { task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: task.value.action_ids[task.value.action_index]!, action_index: task.value.action_index, node_id: prepared.node_ids[task.value.action_index]! }, correlation: prepared.draft.correlation };
    const inspection = prepareDropwiseInspectionCommit({ ...options.context(task), task, now_ms: options.clock.now() },
      { commit_id: options.uuid(), operation_id: options.uuid(), parent_node_id: request.identity.node_id, pause_id: options.uuid(), correlation: prepared.draft.correlation });
    if (inspection.changes[0].replacement.value.status === TaskStatus.Paused) throw new DropwiseIntakeError(DropwiseIntakeErrorCode.PreconditionFailed);
    return { drive: async store => {
      const actor = factory({ store, snapshot: task.value.snapshot });
      while (!options.shutdown_signal?.aborted) {
        const published = store.readTask(task.entity_id);
        if (published === null) return DropwiseExecutionCode.InvalidState;
        if (published.value.status === TaskStatus.Cancelled) return null;
        const result = await actor.execute({ ...request, expected_task_version: published.value.task_version }, options.wait_for_device_control);
        if (result.status === DropwiseExecutionStatus.Succeeded || result.status === DropwiseExecutionStatus.Cancelled) return null;
        if (result.status === DropwiseExecutionStatus.Paused) return ServiceDropwiseTaskCode.TaskPaused;
        if (result.status === DropwiseExecutionStatus.BoundaryPaused) {
          if (!options.wait_for_device_control) return DropwiseExecutionCode.InvalidState;
          await options.wait_for_device_control(result.task);
          continue;
        }
        if ("code" in result) return result.code;
        if (result.status === DropwiseExecutionStatus.Waiting) {
          const delay = Date.parse(result.deadline_at) - options.clock.now();
          if (delay > 0) await options.clock.sleep(delay);
        }
      }
      return null;
    } };
  }
}
class StartServiceTaskDriver extends ServiceActionDriver {
  override available(options: ServiceApplicationOptions) { return options.start_factory !== undefined; }
  override prepare(options: ServiceApplicationOptions, prepared: PreparedTaskData, task: SimulationTaskEntity): PreparedAction {
    const factory = options.start_factory;
    if (!factory) throw new StartupArmError(StartupArmErrorCode.PreconditionFailed);
    const request = { task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: task.value.action_ids[task.value.action_index]!, action_index: task.value.action_index, node_id: prepared.node_ids[task.value.action_index]! }, correlation: prepared.draft.correlation };
    const input = { ...options.context(task), task, now_ms: options.clock.now() };
    const inspection = prepareStartupInspectionCommit(input, { commit_id: options.uuid(), operation_id: options.uuid(),
      pause_id: options.uuid(), parent_node_id: request.identity.node_id, correlation: prepared.draft.correlation });
    if (inspection.changes[0].replacement.value.status === TaskStatus.Paused) {
      StartupArmReservation.create({ ...input, parent_node_id: request.identity.node_id, arm_node_id: options.uuid(),
        execution_identity: { unit_id: options.uuid(), operation_id: options.uuid() } });
    }
    return { drive: async store => {
      const published = store.readTask(task.entity_id); if (published === null) return StartupDriverCode.InvalidState;
      const result = await factory({ store, snapshot: task.value.snapshot }).execute(
        { ...request, expected_task_version: published.value.task_version }, options.wait_for_device_control);
      if (result.status === StartupDriverStatus.Paused) return ServiceStartTaskCode.TaskPaused;
      return "code" in result ? result.code : null;
    } };
  }
}
class ShakeServiceTaskDriver extends ServiceActionDriver {
  override available(options: ServiceApplicationOptions) { return options.shake_factory !== undefined; }
  override prepare(options: ServiceApplicationOptions, prepared: PreparedTaskData, task: SimulationTaskEntity): PreparedAction {
    const factory = options.shake_factory;
    if (!factory) throw new WaterPositionError(WaterPositionErrorCode.PreconditionFailed);
    const request = { task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: task.value.action_ids[task.value.action_index]!, action_index: task.value.action_index, node_id: prepared.node_ids[task.value.action_index]! }, correlation: prepared.draft.correlation };
    shakePositionPolicy.createReservation({ ...options.context(task), task, now_ms: options.clock.now(), parent_node_id: request.identity.node_id,
      execution_identity: { unit_id: options.uuid(), operation_id: options.uuid() } });
    return { drive: async store => {
      const actor = factory({ store, snapshot: task.value.snapshot });
      while (!options.shutdown_signal?.aborted) {
        const published = store.readTask(task.entity_id);
        if (published === null) return ShakeDriverCode.InvalidState;
        if (published.value.status === TaskStatus.Cancelled) return null;
        if (published.value.status === TaskStatus.Paused) {
          if (!options.wait_for_device_control) return ShakeDriverCode.InvalidState;
          await options.wait_for_device_control(published);
          continue;
        }
        const result = await actor.execute({ ...request, expected_task_version: published.value.task_version });
        if (result.status === ShakeDriverStatus.Succeeded || result.status === ShakeDriverStatus.Cancelled) return null;
        if (result.status === ShakeDriverStatus.Paused) {
          if (!options.wait_for_device_control) return ShakeDriverCode.InvalidState;
          await options.wait_for_device_control(result.task);
          continue;
        }
        if ("code" in result) return result.code;
        if (result.status === ShakeDriverStatus.Waiting) {
          const delay = Date.parse(result.deadline_at) - options.clock.now();
          if (delay > 0) {
            const signal = options.device_control_signal?.(result.task) ?? options.shutdown_signal;
            try { await options.clock.sleep(delay, signal); }
            catch (error) { if (!signal?.aborted) throw error; }
          }
        }
      }
      return null;
    } };
  }
}
class CleanServiceTaskDriver extends ServiceActionDriver {
  override available(options: ServiceApplicationOptions) { return options.clean_factory !== undefined; }
  override prepare(options: ServiceApplicationOptions, prepared: PreparedTaskData, task: SimulationTaskEntity): PreparedAction {
    const factory = options.clean_factory;
    if (!factory) throw new WaterPositionError(WaterPositionErrorCode.PreconditionFailed);
    const request = { task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: task.value.action_ids[task.value.action_index]!, action_index: task.value.action_index, node_id: prepared.node_ids[task.value.action_index]! }, correlation: prepared.draft.correlation };
    try { standaloneCleanPositionPolicy.prepareAdvance({ ...options.context(task), task, now_ms: options.clock.now(), parent_node_id: request.identity.node_id },
      options.uuid(), { ...prepared.draft.correlation, operation_id: options.uuid() }); }
    catch (error) { if (error instanceof StandaloneCleanError) throw new WaterPositionError(WaterPositionErrorCode.PreconditionFailed); throw error; }
    return { drive: async store => {
      const actor = factory({ store, snapshot: task.value.snapshot });
      while (!options.shutdown_signal?.aborted) {
        const published = store.readTask(task.entity_id);
        if (published === null) return CleanDriverCode.InvalidState;
        if (published.value.status === TaskStatus.Cancelled) return null;
        const result = await actor.execute({ ...request, expected_task_version: published.value.task_version });
        if (result.status === CleanDriverStatus.Succeeded) return this.complete(options, store, task.entity_id, request.correlation);
        if (result.status === CleanDriverStatus.Cancelled) return null;
        if (result.status === CleanDriverStatus.Paused) {
          if (!options.wait_for_device_control) return CleanDriverCode.InvalidState;
          await options.wait_for_device_control(result.task);
          continue;
        }
        if ("code" in result) return result.code;
        if (result.status === CleanDriverStatus.Waiting) {
          const delay = Date.parse(result.deadline_at) - options.clock.now();
          if (delay > 0) await options.clock.sleep(delay);
        }
      }
      return null;
    } };
  }
  private async complete(options: ServiceApplicationOptions, store: SimulationBusinessPort, task_id: string, correlation: PreparedTaskData["draft"]["correlation"]): Promise<ServiceTaskFailureCode | null> {
    const gate = options.storage(); if (!gate.writable) return CleanDriverCode.StorageUnavailable;
    const task = store.readTask(task_id); if (task === null) return CleanDriverCode.InvalidState;
    const draft = completeStandaloneCleanTaskCommit({ ...options.context(task), task, now_ms: options.clock.now() },
      { commit_id: options.uuid(), operation_id: options.uuid(), completion_event_id: options.uuid(), correlation });
    const result = await store.commit(draft);
    if (result.status !== WriteStatus.Durable && !(result.status === WriteStatus.AlreadyCommitted && result.commit_id === draft.commit_id)) return ServiceCleanTaskCode.CompletionNotDurable;
    const current = options.storage();
    if (!current.writable || current.storage_epoch !== gate.storage_epoch || result.receipt.storage_epoch !== gate.storage_epoch) return CleanDriverCode.StorageEpochChanged;
    if (!sameValue(store.readTask(task_id), draft.changes[0].replacement) || !sameValue(store.readDevice(draft.payload.device_id), draft.changes[1].replacement)) return CleanDriverCode.StateChanged;
    return null;
  }
}
class TitrationServiceTaskDriver extends ServiceActionDriver {
  override available(options: ServiceApplicationOptions) { return options.titration_factory !== undefined; }
  override prepare(options: ServiceApplicationOptions, prepared: PreparedTaskData, task: SimulationTaskEntity): PreparedAction {
    const factory = options.titration_factory, action = task.value.plan.move_list[task.value.action_index];
    if (!factory || action?.action !== ActionType.Titrate || (action.post_clean_count ?? 0) !== 0) throw new TitrationInspectionError();
    const request = { task_id: task.entity_id, expected_task_version: task.value.task_version,
      action_id: task.value.action_ids[task.value.action_index]!, action_index: task.value.action_index, parent_node_id: prepared.node_ids[task.value.action_index]!, correlation: prepared.draft.correlation };
    const inspection = prepareTitrationInspectionCommit({ ...options.context(task), task, now_ms: options.clock.now() }, {
      commit_id: options.uuid(), operation_id: options.uuid(), parent_node_id: request.parent_node_id,
      vision_session_id: options.uuid(), pause_id: options.uuid(), correlation: request.correlation,
    });
    if (inspection.changes[0].replacement.value.status === TaskStatus.Paused) throw new TitrationInspectionError();
    return { drive: async (store, serial) => {
      const control_signal = options.next_titration_control_signal?.();
      const wait_for_control = options.wait_for_device_control;
      const driver = factory({ store, serial, snapshot: task.value.snapshot, ...(control_signal ? { control_signal } : {}),
        ...(wait_for_control ? { wait_for_control } : {}) });
      return titrationTaskOutcome(await driver.execute(request, options.shutdown_signal ?? new AbortController().signal));
    } };
  }
}
export const actionDrivers: Readonly<Record<ActionType, ServiceActionDriver>> = Object.freeze({
  [ActionType.Wait]: new WaitServiceTaskDriver(), [ActionType.Uv]: new UvServiceTaskDriver(),
  [ActionType.Water]: new WaterServiceTaskDriver(), [ActionType.Add]: new AddServiceTaskDriver(),
  [ActionType.Shake]: new ShakeServiceTaskDriver(), [ActionType.Clean]: new CleanServiceTaskDriver(),
  [ActionType.Dropwise]: new DropwiseServiceTaskDriver(), [ActionType.Start]: new StartServiceTaskDriver(),
  [ActionType.Titrate]: new TitrationServiceTaskDriver(),
});
