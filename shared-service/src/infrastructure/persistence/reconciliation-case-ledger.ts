import { EntityKind } from "../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { EffectDestinationKind, JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { ReconciliationItemKind, ReconciliationStatus } from "../../../../contracts/src/reconciliation-query.js";
import type { ReconciliationCase, ReconciliationItem, SavedReconciliationObservation } from "../../../../contracts/src/reconciliation-query.js";
import type { ReconciliationSubmitInput } from "../../../../contracts/src/reconciliation-submit.js";
import { checkReconciliationSubmission } from "../../domain/reconciliation-submission.js";
import type { DurableReceipt, SendIntentPayload } from "../../../../contracts/src/journal.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";

type Entities = ReadonlyMap<string, SimulationBusinessEntity>;
function collect(entities: Entities) {
  const values = [...entities.values()];
  const device = values.find(value => value.entity_kind === EntityKind.Device);
  const tasks = values.filter(value => value.entity_kind === EntityKind.Task)
    .filter(({ value }) => value.status === TaskStatus.Interrupted || value.pause?.locked === true);
  const inventories = values.filter(value => value.entity_kind === EntityKind.Inventory)
    .filter(({ value }) => value.unresolved_effects.length > 0 || (value.knowledge === PhysicalKnowledge.Unknown && value.reserved.numerator !== "0"));
  if (!device || !(tasks.length || inventories.length || device.value.unresolved_effects.length)) return null;
  return { device, tasks, inventories };
}
type Sources = NonNullable<ReturnType<typeof collect>>;
function affectedOperations({ device, tasks, inventories }: Sources): Set<string> {
  const ids = new Set([...device.value.unresolved_effects, ...inventories.flatMap(({ value }) => value.unresolved_effects)]);
  for (const { value } of tasks) if (value.inflight_unit) ids.add(value.inflight_unit.operation_id);
  return ids;
}
function remaining(sources: Sources, ids: Set<string>, intents: readonly SendIntentPayload[]): ReconciliationItem[] {
  const items: ReconciliationItem[] = [...ids].map(operation_id => ({ kind: ReconciliationItemKind.HistoricalEffect, operation_id }));
  for (const { value } of sources.inventories) items.push({ kind: ReconciliationItemKind.SourceStock, source_id: value.source_id, batch_id: value.batch_id });
  const { device } = sources;
  const resources = new Set(intents.flatMap(intent => intent.resources));
  for (const resource_id of resources) {
    if (resource_id === DeviceResource.Valve) {
      if (device.value.liquid_path.valve.output_us.knowledge === PhysicalKnowledge.Unknown) items.push({ kind: ReconciliationItemKind.ValveState, resource_id });
      continue;
    }
    if (resource_id === DeviceResource.System || resource_id === DeviceResource.Platform) continue;
    const state = device.value.resources[resource_id];
    if (state.stopped.value !== true) items.push({ kind: ReconciliationItemKind.Stopped, resource_id });
    if (state.reference.knowledge === PhysicalKnowledge.Unknown || state.position.knowledge === PhysicalKnowledge.Unknown) {
      items.push({ kind: ReconciliationItemKind.AxisReference, resource_id });
    }
  }
  if (ids.size > 0 && resources.size === 0) items.push({ kind: ReconciliationItemKind.Stopped, resource_id: DeviceResource.System });
  if (resources.has(DeviceResource.Syringe) && device.value.liquid_path.syringe_contents.knowledge === PhysicalKnowledge.Unknown) {
    items.push({ kind: ReconciliationItemKind.SyringeContents, resource_id: DeviceResource.Syringe });
  }
  const tubes = new Set(intents.flatMap(intent => intent.member_effects.flatMap(({ destination }) =>
    destination.kind === EffectDestinationKind.Target ? [destination.tube_id] : [])));
  for (const tube_id of tubes) items.push({ kind: ReconciliationItemKind.TargetContents, tube_id });
  return items;
}

export class ReconciliationCaseLedger {
  private anchor: { reconciliation_id: string; version: number; versions: readonly (readonly [string, number])[] } | null = null;
  private observations: SavedReconciliationObservation[] = [];

  remember(entities: Entities, receipt: DurableReceipt): void {
    const sources = collect(entities);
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
  apply(input: ReconciliationSubmitInput, entities: Entities, facts: Iterable<DurableFact>, receipt: DurableReceipt): void {
    const anchor = this.anchor;
    if (!anchor || checkReconciliationSubmission(this.read(entities, facts), input) !== null) {
      throw new Error("Reconciliation submission does not match the published case.");
    }
    this.observations.push(...input.observations.map(observation => ({ observation: structuredClone(observation), event_id: receipt.event_id })));
    this.anchor = { ...anchor, version: anchor.version + 1 };
  }

  fork(): ReconciliationCaseLedger {
    const copy = new ReconciliationCaseLedger();
    copy.anchor = structuredClone(this.anchor);
    copy.observations = structuredClone(this.observations);
    return copy;
  }
  read(entities: Entities, facts: Iterable<DurableFact>): ReconciliationCase | null {
    if (!this.anchor) return null;
    const sources = collect(entities);
    if (!sources) return null;
    const ids = affectedOperations(sources);
    const intents = new Map<string, { draft: Extract<DurableFact["draft"], { event_type: JournalEventType.SendIntent }>; event_id: string }>();
    for (const { draft, receipt } of facts) {
      if (draft.event_type === JournalEventType.SendIntent && ids.has(draft.payload.operation_id)) {
        intents.set(draft.payload.operation_id, { draft, event_id: receipt.event_id });
      }
    }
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
      remaining_items: remaining(sources, ids, [...intents.values()].map(entry => entry.draft.payload)).filter(item =>
        item.kind !== ReconciliationItemKind.HistoricalEffect || !this.observations.some(({ observation }) =>
          observation.operation_id.toLowerCase() === item.operation_id.toLowerCase())),
    });
  }
}
