import { EntityKind } from "../../../../contracts/src/common.js";
import { DeviceResource, type StateResource } from "../../../../contracts/src/device.js";
import { EffectDestinationKind, JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import { ReconciliationItemKind, ReconciliationScope, ReconciliationStatus } from "../../../../contracts/src/reconciliation-query.js";
import type { ReconciliationCase, ReconciliationItem, ReconciliationSummary, SavedReconciliationObservation } from "../../../../contracts/src/reconciliation-query.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { ApiErrorCode } from "../../../../contracts/src/runtime.js";
import type { ReconciliationSubmitInput } from "../../../../contracts/src/reconciliation-submit.js";
import { checkReconciliationSubmission } from "../../domain/reconciliation-submission.js";
import type { DurableReceipt, SendIntentPayload } from "../../../../contracts/src/journal.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";
import { latestReconciliationStop } from "./reconciliation-stop-evidence.js";
import type { ReconciliationIntent, ReconciliationStop } from "./reconciliation-stop-evidence.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { planInventoryReconciliation, resolvedStock } from "./reconciliation-stock.js";
import { isLockedUnknownDose, planDoseReconciliation, resolvedDose } from "./reconciliation-dose.js";
import { interruptedTransfer, planMotionReconciliation, resolveMotion } from "./reconciliation-motion.js";

type Entities = ReadonlyMap<string, SimulationBusinessEntity>;
function collect(entities: Entities, resolvedTasks: ReadonlySet<string>) {
  const values = [...entities.values()];
  const device = values.find(value => value.entity_kind === EntityKind.Device);
  const tasks = values.filter(value => value.entity_kind === EntityKind.Task)
    .filter(({ entity_id, value }) => !resolvedTasks.has(entity_id) && (value.status === TaskStatus.Interrupted || value.pause?.locked === true));
  const inventories = values.filter(value => value.entity_kind === EntityKind.Inventory)
    .filter(({ value }) => value.unresolved_effects.length > 0 || ((value.knowledge === StateCertainty.Unknown || tasks.length > 0) && value.reserved.numerator !== "0"));
  if (!device || !(tasks.length || inventories.length || device.value.unresolved_effects.length)) return null;
  return { device, tasks, inventories };
}
type Sources = NonNullable<ReturnType<typeof collect>>;
function affectedOperations({ device, tasks, inventories }: Sources): Set<string> {
  const ids = new Set([...device.value.unresolved_effects, ...inventories.flatMap(({ value }) => value.unresolved_effects)]);
  for (const { value } of tasks) if (value.inflight_unit) ids.add(value.inflight_unit.operation_id);
  return ids;
}
function stoppedItem(resource_id: StateResource, stop: ReconciliationStop | null): ReconciliationItem {
  return { kind: ReconciliationItemKind.Stopped, resource_id, ...(stop && { evidence_id: stop.event_id }) };
}
function resourceItems(resource_id: StateResource, device: Sources["device"]["value"], lostReference: boolean, stop: ReconciliationStop | null): ReconciliationItem[] {
  if (resource_id === DeviceResource.Valve) {
    return lostReference || device.liquid_path.valve.output_us.knowledge === StateCertainty.Unknown ? [{ kind: ReconciliationItemKind.ValveState, resource_id }] : [];
  }
  if (resource_id === DeviceResource.System || resource_id === DeviceResource.Platform) return [];
  const items = [stoppedItem(resource_id, stop)], state = device.resources[resource_id];
  if (lostReference || state.reference.knowledge === StateCertainty.Unknown
    || state.position.knowledge === StateCertainty.Unknown) items.push({ kind: ReconciliationItemKind.AxisReference, resource_id });
  return items;
}
function remaining(sources: Sources, ids: Set<string>, intents: readonly SendIntentPayload[], stop: ReconciliationStop | null): ReconciliationItem[] {
  const items: ReconciliationItem[] = [...ids].map(operation_id => ({ kind: ReconciliationItemKind.HistoricalEffect, operation_id }));
  for (const { value } of sources.inventories) items.push({ kind: ReconciliationItemKind.SourceStock, source_id: value.source_id, batch_id: value.batch_id });
  const { device } = sources;
  const unknownDose = sources.tasks.some(task => isLockedUnknownDose(task) !== null);
  const transfer = sources.tasks.some(interruptedTransfer);
  const resources = new Set(intents.flatMap(intent => intent.resources));
  for (const resource of resources) items.push(...resourceItems(resource, device.value, transfer || unknownDose && resource === DeviceResource.Syringe, stop));
  if (ids.size > 0 && resources.size === 0) items.push(stoppedItem(DeviceResource.System, stop));
  if (resources.has(DeviceResource.Syringe) && (transfer || unknownDose || device.value.liquid_path.syringe_contents.knowledge === StateCertainty.Unknown)) {
    items.push({ kind: ReconciliationItemKind.SyringeContents, resource_id: DeviceResource.Syringe });
  }
  const tubes = new Set(intents.flatMap(intent => intent.member_effects.flatMap(({ destination }) =>
    destination.kind === EffectDestinationKind.Target ? [destination.tube_id] : [])));
  for (const tube_id of tubes) items.push({ kind: ReconciliationItemKind.TargetContents, tube_id });
  return items;
}

function canFinalizeWait(current: ReconciliationCase, entities: Entities): boolean {
  if (current.tasks.length === 0 || current.remaining_items.length > 0 || current.operations.length > 0 || current.inventories.length > 0) return false;
  if ([...entities.values()].some(entity => entity.entity_kind === EntityKind.Inventory && entity.value.reserved.numerator !== "0")) return false;
  return current.tasks.every(({ task_id }) => {
    const task = entities.get(`task/${task_id}`);
    return task?.entity_kind === EntityKind.Task && task.value.status === TaskStatus.Interrupted && task.value.inflight_unit === null
      && task.value.budgets.every(budget => budget.reserved_steps === "0")
      && task.value.plan.move_list.every(action => action.action === ActionType.Wait);
  });
}
function coversItem(item: ReconciliationItem, saved: SavedReconciliationObservation, deviceVersion: number, stop: ReconciliationStop | null): boolean {
  const { observation } = saved;
  if (item.kind === ReconciliationItemKind.HistoricalEffect && observation.kind === item.kind) {
    return observation.operation_id.toLowerCase() === item.operation_id.toLowerCase();
  }
  if (item.kind !== ReconciliationItemKind.Stopped || observation.kind !== item.kind || !stop) return false;
  return item.resource_id === observation.resource_id && saved.device_state_version === deviceVersion
    && saved.service_instance_id === stop.service_instance_id && observation.evidence_ids[0].toLowerCase() === stop.event_id.toLowerCase();
}
function summarize({ reconciliation_id, status, version, device_id, device_state_version }: ReconciliationCase): ReconciliationSummary {
  return { reconciliation_id, status, version, device_id, device_state_version };
}

export class ReconciliationCaseLedger {
  private anchor: { reconciliation_id: string; version: number; versions: readonly (readonly [string, number])[] } | null = null;
  private observations: SavedReconciliationObservation[] = [];
  private resolved = new Map<string, ReconciliationCase>();
  private resolvedTasks = new Set<string>();
  private sources: SimulationSnapshot["sources"] = [];

  initialize(snapshot: SimulationSnapshot): void { this.sources = snapshot.sources; }

  isResolvedTask(task_id: string): boolean { return this.resolvedTasks.has(task_id); }

  remember(entities: Entities, receipt: DurableReceipt): void {
    const sources = collect(entities, this.resolvedTasks);
    if (!sources) {
      this.anchor = null;
      this.observations = [];
      return;
    }
    const { device, tasks, inventories } = sources;
    const versions = [device, ...tasks, ...inventories].map(entity => [entity.entity_id, entity.version] as const);
    if (this.anchor && sameValue(this.anchor.versions, versions)) return;
    this.anchor = { reconciliation_id: this.anchor?.reconciliation_id ?? receipt.event_id,
      version: (this.anchor?.version ?? 0) + 1, versions };
  }
  check(input: ReconciliationSubmitInput, entities: Entities, facts: ReadonlyMap<string, DurableFact>, service_instance_id: string): ApiErrorCode | null {
    const plan = this.planSubmission(input, entities, facts, service_instance_id);
    return typeof plan === "string" ? plan : null;
  }

  private planSubmission(input: ReconciliationSubmitInput, entities: Entities, facts: ReadonlyMap<string, DurableFact>, service_instance_id: string) {
    const current = this.read(entities, facts.values(), input.reconciliation_id, service_instance_id);
    const conflict = checkReconciliationSubmission(current, input);
    if (conflict !== null) return conflict;
    const anchor = this.anchor;
    if (!current || !anchor || current.version >= Number.MAX_SAFE_INTEGER) return ApiErrorCode.PreconditionFailed;
    const dosePlan = input.finalize && input.system_state_event_id !== undefined ? planDoseReconciliation(current, input, entities, facts) : null;
    const motion = input.finalize && !dosePlan && input.system_state_event_id ? planMotionReconciliation(current, input, entities, facts) : null;
    if (input.system_state_event_id !== undefined && !dosePlan && !motion) return ApiErrorCode.PreconditionFailed;
    const updates = motion?.stocks ?? (input.finalize ? planInventoryReconciliation(current, input, entities, this.sources) : null);
    if (input.finalize && !dosePlan && !updates && !canFinalizeWait(current, entities)) return ApiErrorCode.PreconditionFailed;
    return { current, anchor, updates, dosePlan, motion };
  }

  prepare(input: ReconciliationSubmitInput, entities: Entities, facts: ReadonlyMap<string, DurableFact>, service_instance_id: string) {
    const plan = this.planSubmission(input, entities, facts, service_instance_id);
    if (typeof plan === "string") return null;
    const { current, anchor, updates, dosePlan, motion } = plan;
    return (receipt: DurableReceipt, recorded_at: string): Map<string, SimulationBusinessEntity> | null => {
      const version = current.version + 1;
      if (input.finalize) {
        const inventories = updates?.map(update => resolvedStock(update, receipt.event_id, current.device_state_version));
        const dose = dosePlan ? resolvedDose(dosePlan, receipt.event_id, recorded_at) : motion ? resolveMotion(motion, receipt.event_id, recorded_at) : null;
        const replacements = inventories || dose ? new Map(entities) : null;
        for (const inventory of inventories ?? []) replacements?.set(`inventory/${inventory.entity_id}`, inventory);
        if (dose && replacements) {
          replacements.set(`device/${dose.device.entity_id}`, dose.device);
          replacements.set(`task/${dose.task.entity_id}`, dose.task);
        }
        const observations = [...current.observations, ...input.observations.map(observation => ({ observation, event_id: receipt.event_id }))];
        const result = dose ? {
          device: dose.device.value, device_state_version: dose.device.value.device_state_version,
          tasks: current.tasks.map(task => ({ ...task, status: dose.task.value.status, task_version: dose.task.value.task_version })),
          operations: current.operations.map(operation => ({ ...operation, resolved_by: current.reconciliation_id })),
        } : {};
        this.resolved.set(current.reconciliation_id.toLowerCase(), { ...current, ...result, version, status: ReconciliationStatus.Resolved,
          remaining_items: [], inventories: inventories?.map(entity => entity.value) ?? current.inventories, observations });
        for (const { task_id } of current.tasks) this.resolvedTasks.add(task_id);
        this.anchor = null;
        this.observations = [];
        return replacements;
      }
      this.observations.push(...input.observations.map(observation => ({ observation: structuredClone(observation), event_id: receipt.event_id,
        ...(observation.kind === ReconciliationItemKind.Stopped ? { device_state_version: current.device_state_version, service_instance_id } : {}) })));
      this.anchor = { ...anchor, version };
      return null;
    };
  }

  checkpoint(expired: ReadonlySet<string>) {
    return {
      anchor: this.anchor,
      observations: this.observations,
      resolved: [...this.resolved].filter(([, item]) => !item.tasks.length || !item.tasks.every(task => expired.has(task.task_id))),
      resolvedTasks: [...this.resolvedTasks],
      sources: this.sources,
    };
  }
  restore(saved: ReturnType<ReconciliationCaseLedger["checkpoint"]>): void {
    this.anchor = saved.anchor;
    this.observations = saved.observations;
    this.resolved = new Map(saved.resolved);
    this.resolvedTasks = new Set(saved.resolvedTasks);
    this.sources = saved.sources;
  }
  fork(): ReconciliationCaseLedger {
    const copy = new ReconciliationCaseLedger();
    copy.anchor = structuredClone(this.anchor);
    copy.observations = structuredClone(this.observations);
    copy.resolved = new Map(this.resolved);
    copy.resolvedTasks = new Set(this.resolvedTasks);
    copy.sources = this.sources;
    return copy;
  }

  summaries(entities: Entities, facts: Iterable<DurableFact>, scope: ReconciliationScope): ReconciliationSummary[] {
    const items = scope === ReconciliationScope.Open ? [] : [...this.resolved.values()].map(summarize);
    if (scope !== ReconciliationScope.Resolved) {
      const current = this.read(entities, facts);
      if (current) items.push(summarize(current));
    }
    return items;
  }

  read(entities: Entities, facts: Iterable<DurableFact>, id?: string, service_instance_id?: string): ReconciliationCase | null {
    if (id !== undefined) {
      const key = id.toLowerCase();
      const saved = this.resolved.get(key);
      if (saved) return structuredClone(saved);
      if (this.anchor?.reconciliation_id.toLowerCase() !== key) return null;
    }
    if (!this.anchor) return null;
    const sources = collect(entities, this.resolvedTasks);
    if (!sources) return null;
    const ids = affectedOperations(sources);
    const evidence = [...facts];
    const intents = new Map<string, ReconciliationIntent>();
    for (const { draft, receipt } of evidence) {
      if (draft.event_type === JournalEventType.SendIntent && ids.has(draft.payload.operation_id)) {
        intents.set(draft.payload.operation_id, { draft, event_id: receipt.event_id, record_seq: receipt.record_seq });
      }
    }
    const stop = latestReconciliationStop(evidence, intents, sources.device.value.communication_generation);
    const currentStop = stop && (service_instance_id === undefined || service_instance_id === stop.service_instance_id) ? stop : null;
    const operations = [...ids].sort().map(operation_id => {
      const sent = intents.get(operation_id);
      const task = sources.tasks.find(({ value }) => value.inflight_unit?.operation_id === operation_id);
      return { operation_id, event_id: sent?.event_id ?? null, request_id: sent?.draft.correlation.request_id ?? null,
        task_id: sent?.draft.correlation.task_id ?? task?.entity_id ?? null };
    });
    const { reconciliation_id, version } = this.anchor, { device, tasks, inventories } = sources;
    return structuredClone({ reconciliation_id, version, status: ReconciliationStatus.Open,
      device_id: device.entity_id, device_state_version: device.value.device_state_version, device: device.value,
      tasks: tasks.map(({ value }) => ({ task_id: value.task_id, task_version: value.task_version, status: value.status })),
      inventories: inventories.map(({ value }) => value), operations, observations: this.observations,
      ...(currentStop ? { stop_event_id: currentStop.event_id, ...(currentStop.system_state_event_id
        ? { system_state_event_id: currentStop.system_state_event_id } : {}) } : {}),
      remaining_items: remaining(sources, ids, [...intents.values()].map(entry => entry.draft.payload), currentStop).filter(item =>
        !this.observations.some(saved => coversItem(item, saved, device.value.device_state_version, currentStop))),
    });
  }
}
