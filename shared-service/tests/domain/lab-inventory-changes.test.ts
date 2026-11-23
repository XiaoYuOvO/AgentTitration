import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { PhysicalBasis, StateCertainty } from "../../../contracts/src/physical-state.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { QueryStatus } from "../../../contracts/src/service-requests.js";
import { prepareInventory } from "../../src/domain/lab-inventory-changes.js";
import { initialSourceInventory } from "../../src/domain/lab-source-validation.js";

it("盘点不能覆盖库存预留或有未决证据的未知影响", () => {
  const initial = initialSourceInventory(randomUUID());
  const count = { section: LabDataSchemaName.Inventory as const, action: LabDataSchemaName.Count as const, source_id: initial.source_id,
    expected_inventory_version: 1, volume_ml: 1, observation: "读数" };
  for (const current of [{ ...initial, reserved: { numerator: "1", denominator: "3" } }, { ...initial, evidence_ids: [randomUUID()] }]) {
    expect(prepareInventory(count, current, 0, randomUUID)).toMatchObject({ status: QueryStatus.Rejected, error: { code: ApiErrorCode.PreconditionFailed } });
  }
});

it("补充保留不足一纳升的原有准确余额", () => {
  const initial = initialSourceInventory(randomUUID());
  const current = { ...initial, knowledge: StateCertainty.Known as const, basis: PhysicalBasis.OperatorDeclared,
    evidence_ids: [randomUUID()], remaining: { numerator: "1", denominator: "3" } };
  const refill = { section: LabDataSchemaName.Inventory as const, action: LabDataSchemaName.Replenish as const, source_id: current.source_id,
    expected_inventory_version: 1, volume_ml: 0.000001, observation: "已补充" };
  expect(prepareInventory(refill, current, 0, randomUUID)).toMatchObject({ status: QueryStatus.Ok,
    data: { record: { version: 2, remaining: { numerator: "4", denominator: "3" } } } });
});
