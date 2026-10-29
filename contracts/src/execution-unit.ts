export enum ExecutionUnitKind {
  Device = "device",
  Parallel = "parallel",
}
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { ActionProgressSchema } from "./action-progress.js";
import { DependencyVersionsSchema } from "./action-subprogress.js";
import { PositiveInteger, SchemaVersion, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { NativeCommandSchema, ParallelSchema } from "./device.js";
import { MemberEffectSchema } from "./journal-schema.js";

const fields = {
  schema_version: SchemaVersion, unit_id: Uuid, operation_id: Uuid, node_id: Uuid,
  plan_revision: PositiveInteger, dependency_versions: DependencyVersionsSchema,
  next_progress: ActionProgressSchema,
};
const member0 = Type.Intersect([MemberEffectSchema, Type.Object({ member_index: Type.Literal(0) })]);
const member1 = Type.Intersect([MemberEffectSchema, Type.Object({ member_index: Type.Literal(1) })]);
export const DeviceUnitSchema = Type.Object({
  ...fields, kind: Type.Literal(ExecutionUnitKind.Device), command: Type.Exclude(NativeCommandSchema, ParallelSchema),
  member_effects: Type.Tuple([member0]),
}, { additionalProperties: false });
export const ParallelUnitSchema = Type.Object({
  ...fields, kind: Type.Literal(ExecutionUnitKind.Parallel), command: ParallelSchema,
  member_effects: Type.Tuple([member0, member1]),
}, { additionalProperties: false });
export const ExecutionUnitSchema = Type.Union([DeviceUnitSchema, ParallelUnitSchema]);
export type DeviceUnit = DeepReadonly<Static<typeof DeviceUnitSchema>>;
export type ParallelUnit = DeepReadonly<Static<typeof ParallelUnitSchema>>;
export type ExecutionUnit = DeepReadonly<Static<typeof ExecutionUnitSchema>>;
