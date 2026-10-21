import { Type } from "@sinclair/typebox";
import type { Static, TProperties } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, SchemaVersion, Timestamp, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { ReferenceResourceSchema } from "./device.js";
import type { ActionName } from "./plan.js";
import { DependencyVersionsSchema } from "./action-subprogress.js";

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
