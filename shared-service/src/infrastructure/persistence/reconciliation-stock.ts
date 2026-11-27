import { EntityKind } from "../../../../contracts/src/common.js";
import { PhysicalBasis, StateCertainty } from "../../../../contracts/src/physical-state.js";
import { ReconciliationItemKind } from "../../../../contracts/src/reconciliation-query.js";
import type { ReconciliationCase, ReconciliationObservation } from "../../../../contracts/src/reconciliation-query.js";
import type { ReconciliationSubmitInput } from "../../../../contracts/src/reconciliation-submit.js";
import type { SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";
import type { SimulationBusinessEntity } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { TaskStatus } from "../../../../contracts/src/task-state.js";
import { NumericError, volumeMlToNl } from "../../domain/numeric.js";

type Entities = ReadonlyMap<string, SimulationBusinessEntity>;
type Declaration = Extract<ReconciliationObservation, { kind: ReconciliationItemKind.SourceStock }>;
type StockUpdate = Readonly<{ entity: SimulationInventoryEntity; volume: bigint }>;
const zero = Object.freeze({ numerator: "0", denominator: "1" });
const terminal = new Set([TaskStatus.Failed, TaskStatus.Cancelled, TaskStatus.Succeeded, TaskStatus.Interrupted]);
const sameBatch = (left: string | null, right: string | null) => left?.toLowerCase() === right?.toLowerCase();

export function stockUpdate(declaration: Declaration, entities: Entities, sources: SimulationSnapshot["sources"], scopedEffects?: ReadonlySet<string>): StockUpdate | null {
  const id = declaration.source_id.toLowerCase();
  const entity = entities.get(`inventory/${id}`);
  const source = sources.find(candidate => candidate.source_id.toLowerCase() === id);
  if (entity?.entity_kind !== EntityKind.Inventory || !source?.active || entity.version >= Number.MAX_SAFE_INTEGER) return null;
  const current = entity.value;
  if (!sameBatch(current.batch_id, declaration.batch_id) || !sameBatch(source.batch_id, declaration.batch_id)) return null;
  if (scopedEffects ? current.unresolved_effects.some(id => !scopedEffects.has(id))
    : current.knowledge !== StateCertainty.Unknown || current.reserved.numerator === "0" || current.unresolved_effects.length > 0) return null;
  try {
    const volume = volumeMlToNl(declaration.declared_volume_ml);
    if (volume < 0n || (source.capacity_ml !== null && volume > volumeMlToNl(source.capacity_ml))) return null;
    return { entity, volume };
  } catch (cause) {
    if (cause instanceof NumericError) return null;
    throw cause;
  }
}

export function planInventoryReconciliation(current: ReconciliationCase, input: ReconciliationSubmitInput,
  entities: Entities, sources: SimulationSnapshot["sources"]): readonly StockUpdate[] | null {
  if (current.tasks.length > 0 || current.operations.length > 0 || current.inventories.length === 0
    || input.observations.length !== current.inventories.length) return null;
  if ([...entities.values()].some(entity => entity.entity_kind === EntityKind.Task && !terminal.has(entity.value.status))) return null;
  const updates: StockUpdate[] = [];
  for (const observation of input.observations) {
    if (observation.kind !== ReconciliationItemKind.SourceStock) return null;
    const update = stockUpdate(observation, entities, sources);
    if (!update) return null;
    updates.push(update);
  }
  return updates;
}

export function resolvedStock({ entity, volume }: StockUpdate, event_id: string, device_state_version: number): SimulationInventoryEntity {
  return { ...entity, version: entity.version + 1, value: { ...entity.value, knowledge: StateCertainty.Known,
    remaining: { numerator: volume.toString(), denominator: "1" }, reserved: zero, basis: PhysicalBasis.OperatorDeclared,
    device_state_version, candidate: null, unknown_reason: null, unresolved_effects: [],
    evidence_ids: [event_id] } };
}
