import { describe, expect, it } from "vitest";
import { SimulationInventoryEntitySchema } from "../../../contracts/src/inventory.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { createSimulationInventories } from "../../src/infrastructure/simulation/inventory-fixture.js";
import { createSimulationSnapshot } from "../../src/infrastructure/simulation/snapshot-fixture.js";

const evidence = "00000000-0000-4000-8000-000000000001";
function objects(value: object): object[] {
  return [value, ...Object.values(value).flatMap((child: unknown) =>
    child !== null && typeof child === "object" ? objects(child) : [])];
}

describe("模拟库存初始化候选", () => {
  it("按4个固定来源保留证据和精确余额，全部通过实体校验", () => {
    const entities = createSimulationInventories(evidence);
    const snapshot = createSimulationSnapshot();
    const validate = createValidator(SimulationInventoryEntitySchema);
    expect(entities).toHaveLength(4);
    for (const [index, entity] of entities.entries()) {
      const source = snapshot.sources[index]!;
      expect(entity.entity_id).toBe(source.source_id);
      expect(entity.version).toBe(1);
      expect(entity.value).toEqual({
        schema_version: 1, mock: true, source_id: source.source_id, batch_id: source.batch_id,
        knowledge: "known", remaining: { numerator: index < 2 ? "10000000" : "100000000", denominator: "1" },
        reserved: { numerator: "0", denominator: "1" }, basis: "operator_declared", evidence_ids: [evidence],
        device_state_version: null, candidate: null, unknown_reason: null, unresolved_effects: [],
      });
      expect(validate(entity).valid).toBe(true);
    }
  });

  it("每次重新构造全部对象，同次实体间也没有共享引用", () => {
    const first = createSimulationInventories(evidence);
    const before = structuredClone(first);
    const firstObjects = objects(first);
    const secondObjects = new Set(objects(createSimulationInventories("00000000-0000-4000-8000-000000000002")));
    expect(firstObjects.every((object) => !secondObjects.has(object))).toBe(true);
    expect(new Set(firstObjects).size).toBe(firstObjects.length);
    expect(first).toEqual(before);
  });
});
