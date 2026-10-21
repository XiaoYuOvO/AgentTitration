import { Type } from "@sinclair/typebox";
import type { Static, TProperties } from "@sinclair/typebox";
import { NonNegativeDecimalInteger, NonNegativeInteger, PositiveInteger, SchemaVersion, Timestamp, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { ReferenceResourceSchema } from "./device.js";
import type { ActionName } from "./plan.js";
import { TitrationStateSchema } from "./titration-progress.js";
import { CleanProgressSchema, CleanStageSchema, DependencyVersionsSchema, TransferProgressSchema } from "./action-subprogress.js";

const fields = {
  schema_version: SchemaVersion, action_id: Uuid, action_index: NonNegativeInteger,
  node_id: Uuid, node_index: NonNegativeInteger, dependency_versions: DependencyVersionsSchema,
  pending_unit_id: Type.Union([Uuid, Type.Null()]),
};
const deadline = Type.Union([Timestamp, Type.Null()]);
function progress<const A extends ActionName, const S extends readonly string[], P extends TProperties>(action: A, stages: S, extra: P) {
  const properties = { ...fields, action: Type.Literal(action), ...extra };
  return Type.Union([
    Type.Object({ ...properties, stage: Type.Union(stages.map((stage) => Type.Literal(stage))), completed: Type.Literal(false) }, { additionalProperties: false }),
    Type.Object({ ...properties, stage: Type.Literal("done"), completed: Type.Literal(true) }, { additionalProperties: false }),
  ]);
}

export const StartupProgressSchema = progress("启动", ["inspect", "enable", "reference", "arm"], {
  required_resources: Type.Array(ReferenceResourceSchema, { uniqueItems: true }),
  resource_index: NonNegativeInteger, board_index: NonNegativeInteger,
});
export const WaitProgressSchema = progress("等待", ["waiting"], { deadline_at: deadline });
export const ShakeProgressSchema = progress("振荡", ["inspect", "outward", "dwell", "return"], {
  cycle_index: NonNegativeInteger, cycle_count: PositiveInteger, deadline_at: deadline,
});
export type StartupProgress = DeepReadonly<Static<typeof StartupProgressSchema>>;
export type WaitProgress = DeepReadonly<Static<typeof WaitProgressSchema>>;
export type ShakeProgress = DeepReadonly<Static<typeof ShakeProgressSchema>>;

const batchFields = {
  total_steps: NonNegativeDecimalInteger, delivered_steps: NonNegativeDecimalInteger,
  batch_index: NonNegativeInteger, batch_steps: NonNegativeDecimalInteger,
  transfer_progress: Type.Union([TransferProgressSchema, Type.Null()]),
};
const cleanStages = CleanStageSchema.anyOf.map((stage) => stage.const).filter((stage) => stage !== "done");
export const CleanActionProgressSchema = progress("清洗", cleanStages, CleanProgressSchema.properties);
export const UvProgressSchema = progress("UV", ["inspect", "pump"], {
  total_steps: NonNegativeDecimalInteger, confirmed_steps: NonNegativeDecimalInteger,
});
export const WaterProgressSchema = progress("加水", ["inspect", "source", "aspirate", "target", "dispense"], batchFields);
export type CleanActionProgress = DeepReadonly<Static<typeof CleanActionProgressSchema>>;
export type UvProgress = DeepReadonly<Static<typeof UvProgressSchema>>;
export type WaterProgress = DeepReadonly<Static<typeof WaterProgressSchema>>;

const nullableClean = Type.Union([CleanProgressSchema, Type.Null()]);
export const AddProgressSchema = progress("添加", ["inspect", "pre_clean", "source", "aspirate", "target", "dispense", "post_clean"], {
  ...batchFields, clean_progress: nullableClean,
});
export const DropwiseProgressSchema = progress("滴加", ["inspect", "source", "aspirate", "target", "dispense", "interval", "post_clean"], {
  total_steps: NonNegativeDecimalInteger, delivered_steps: NonNegativeDecimalInteger,
  portion_index: NonNegativeInteger, portion_steps: NonNegativeDecimalInteger,
  portion_delivered_steps: NonNegativeDecimalInteger, batch_index: NonNegativeInteger,
  deadline_at: deadline, clean_progress: nullableClean,
  transfer_progress: Type.Union([TransferProgressSchema, Type.Null()]),
});
export type AddProgress = DeepReadonly<Static<typeof AddProgressSchema>>;
export type DropwiseProgress = DeepReadonly<Static<typeof DropwiseProgressSchema>>;

export const TitrationProgressSchema = progress("滴定", [
  "inspect", "source", "aspirate", "target", "vision", "refill", "final_review", "residue", "post_clean",
], TitrationStateSchema.properties);
export type TitrationProgress = DeepReadonly<Static<typeof TitrationProgressSchema>>;

export const ActionProgressSchema = Type.Union([
  StartupProgressSchema, AddProgressSchema, DropwiseProgressSchema, TitrationProgressSchema,
  CleanActionProgressSchema, WaterProgressSchema, UvProgressSchema, ShakeProgressSchema, WaitProgressSchema,
]);
export const CompletedActionProgressSchema = Type.Union(ActionProgressSchema.anyOf.map((schema) => schema.anyOf[1]));
export type CompletedActionProgress = DeepReadonly<Static<typeof CompletedActionProgressSchema>>;
export type ActionProgress = DeepReadonly<Static<typeof ActionProgressSchema>>;
export type ActionProgressOf<A extends ActionName> = Extract<ActionProgress, { action: A }>;
