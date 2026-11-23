import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import type { LabChange, LabChangesPreview } from "../../../contracts/src/lab-data-changes.js";
import { PhysicalBasis, StateCertainty } from "../../../contracts/src/physical-state.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { QueryStatus, type QueryResult } from "../../../contracts/src/service-requests.js";
import { adjustVolumeNl, volumeMlToNl, type ExactRational } from "./numeric.js";
import { hasInventoryReservation, type LabInventory } from "./lab-source-validation.js";

type Input = Extract<LabChange, { section: LabDataSchemaName.Inventory }>;
type Result = Extract<LabChangesPreview["changes"][number], { section: LabDataSchemaName.Inventory }>;
const balances = {
  [LabDataSchemaName.ReplaceBatch]: (_row, amount) => amount,
  [LabDataSchemaName.Count]: (_row, amount) => amount,
  [LabDataSchemaName.Replenish]: (row, amount) => row.remaining && adjustVolumeNl(row.remaining, amount, 1),
} satisfies Record<Input["action"], (row: LabInventory, amount: ExactRational) => ExactRational | null>;

export function prepareInventory(change: Input, current: LabInventory | undefined, index: number, uuid: () => string): QueryResult<Result> {
  const rejected = (code: ApiErrorCode, message: string) => ({ status: QueryStatus.Rejected, error: { code, message,
    details: { index, current_version: current?.version ?? null } } } as const);
  if (!current || current.version !== change.expected_inventory_version) return rejected(ApiErrorCode.PreconditionFailed, "现场库存身份或版本已变化。");
  if (hasInventoryReservation(current) || (current.knowledge === StateCertainty.Unknown && current.evidence_ids.length > 0)) {
    return rejected(ApiErrorCode.PreconditionFailed, "该来源有待处置的预留或未知影响。");
  }
  const { action, volume_ml, observation } = change;
  if (!observation.trim()) return rejected(ApiErrorCode.ValidationFailed, "库存操作需填写现场观察。");
  let numerator: string;
  try { numerator = volumeMlToNl(volume_ml).toString(); }
  catch { return rejected(ApiErrorCode.ValidationFailed, "库存输入量必须能精确换算为整数纳升。"); }
  const remaining = balances[action](current, { numerator, denominator: "1" });
  if (!remaining) return rejected(ApiErrorCode.PreconditionFailed, "同批补充需先取得已知余额。");
  const record = { ...current, version: current.version + 1, knowledge: StateCertainty.Known as const, basis: PhysicalBasis.OperatorDeclared,
    evidence_ids: [uuid()], remaining };
  return { status: QueryStatus.Ok, data: { section: change.section, id: current.source_id.toLowerCase(), expected_version: current.version,
    adjustment: change.action === LabDataSchemaName.ReplaceBatch ? { action: change.action, volume_ml, observation, new_batch: change.new_batch.toLowerCase() }
      : { action: change.action, volume_ml, observation }, record } };
}
