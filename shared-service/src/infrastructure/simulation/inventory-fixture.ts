import { EntityKind } from "../../../../contracts/src/common.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { PhysicalBasis, type SimulationInventoryEntity } from "../../../../contracts/src/inventory.js";

const fixtureId = (id: number): string => `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
const sources = [
  { source: 41, batch: 51, remaining: "10000000" },
  { source: 42, batch: 52, remaining: "10000000" },
  { source: 43, batch: null, remaining: "100000000" },
  { source: 44, batch: null, remaining: "100000000" },
] as const;

export function createSimulationInventories(evidence_id: string): readonly SimulationInventoryEntity[] {
  return sources.map(({ source, batch, remaining }) => ({
    entity_kind: EntityKind.Inventory, entity_id: fixtureId(source), version: 1,
    value: {
      schema_version: 1, mock: true, source_id: fixtureId(source), batch_id: batch === null ? null : fixtureId(batch),
      knowledge: PhysicalKnowledge.Known, remaining: { numerator: remaining, denominator: "1" },
      reserved: { numerator: "0", denominator: "1" }, basis: PhysicalBasis.OperatorDeclared, evidence_ids: [evidence_id],
      device_state_version: null, candidate: null, unknown_reason: null, unresolved_effects: [],
    },
  }));
}
