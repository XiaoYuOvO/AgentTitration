export enum TitrationStage {
  Inspect = "inspect",
  Source = "source",
  Aspirate = "aspirate",
  Target = "target",
  Vision = "vision",
  Refill = "refill",
  FinalReview = "final_review",
  Residue = "residue",
  PostClean = "post_clean",
  Done = "done",
}
export enum DropwiseStage {
  Inspect = "inspect",
  Source = "source",
  Aspirate = "aspirate",
  Target = "target",
  Dispense = "dispense",
  Interval = "interval",
  PostClean = "post_clean",
  Done = "done",
}
export enum AddStage {
  Inspect = "inspect",
  PreClean = "pre_clean",
  Source = "source",
  Aspirate = "aspirate",
  Target = "target",
  Dispense = "dispense",
  PostClean = "post_clean",
  Done = "done",
}
export enum WaterStage {
  Inspect = "inspect",
  PreClean = "pre_clean",
  Source = "source",
  Aspirate = "aspirate",
  Target = "target",
  Dispense = "dispense",
  Done = "done",
}
export enum UvStage {
  Inspect = "inspect",
  Pump = "pump",
  Done = "done",
}
export enum ShakeStage {
  Inspect = "inspect",
  Outward = "outward",
  Dwell = "dwell",
  Return = "return",
  Done = "done",
}
export enum WaitStage {
  Waiting = "waiting",
  Done = "done",
}
export enum StartupStage {
  Inspect = "inspect",
  Enable = "enable",
  Reference = "reference",
  Arm = "arm",
  Done = "done",
}
import { Type } from "@sinclair/typebox";
import type { Static, TProperties } from "@sinclair/typebox";
import { NonNegativeDecimalInteger, NonNegativeInteger, PositiveInteger, SchemaVersion, Timestamp, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { ReferenceResourceSchema, Steps } from "./device.js";
import { ActionType, type ActionName } from "./plan.js";
import { TitrationStateSchema } from "./titration-progress.js";
import { CleanProgressSchema, CleanStage, DependencyVersionsSchema, TransferProgressSchema } from "./action-subprogress.js";

const fields = {
  schema_version: SchemaVersion, action_id: Uuid, action_index: NonNegativeInteger,
  node_id: Uuid, node_index: NonNegativeInteger, dependency_versions: DependencyVersionsSchema,
  pending_unit_id: Type.Union([Uuid, Type.Null()]),
};
const deadline = Type.Union([Timestamp, Type.Null()]);
function progress<const A extends ActionName, const S extends readonly string[], const D extends string, P extends TProperties>(action: A, stages: S, done: D, extra: P) {
  const properties = { ...fields, action: Type.Literal(action), ...extra };
  return Type.Union([
    Type.Object({ ...properties, stage: Type.Union(stages.map((stage) => Type.Literal<S[number]>(stage))), completed: Type.Literal(false) }, { additionalProperties: false }),
    Type.Object({ ...properties, stage: Type.Literal(done), completed: Type.Literal(true) }, { additionalProperties: false }),
  ]);
}

export const StartupProgressSchema = progress(ActionType.Start, [StartupStage.Inspect, StartupStage.Enable, StartupStage.Reference, StartupStage.Arm], StartupStage.Done, {
  required_resources: Type.Array(ReferenceResourceSchema, { uniqueItems: true }),
  resource_index: NonNegativeInteger, board_index: NonNegativeInteger,
});
export const WaitProgressSchema = progress(ActionType.Wait, [WaitStage.Waiting], WaitStage.Done, { deadline_at: deadline });
export const ShakeProgressSchema = progress(ActionType.Shake, [ShakeStage.Inspect, ShakeStage.Outward, ShakeStage.Dwell, ShakeStage.Return], ShakeStage.Done, {
  cycle_index: NonNegativeInteger, cycle_count: PositiveInteger, deadline_at: deadline, origin_steps: Type.Optional(Type.Union([Steps, Type.Null()])),
});
export type StartupProgress = DeepReadonly<Static<typeof StartupProgressSchema>>;
export type WaitProgress = DeepReadonly<Static<typeof WaitProgressSchema>>;
export type ShakeProgress = DeepReadonly<Static<typeof ShakeProgressSchema>>;

const batchFields = {
  total_steps: NonNegativeDecimalInteger, delivered_steps: NonNegativeDecimalInteger,
  batch_index: NonNegativeInteger, batch_steps: NonNegativeDecimalInteger,
  transfer_progress: Type.Union([TransferProgressSchema, Type.Null()]),
};
const cleanStages = [CleanStage.Inspect, CleanStage.Lift, CleanStage.Waste, CleanStage.Lower, CleanStage.IntakeValve, CleanStage.Aspirate, CleanStage.Settle, CleanStage.DispenseValve, CleanStage.ParallelDispense, CleanStage.PostLift, CleanStage.Done] as const;
export const CleanActionProgressSchema = progress(ActionType.Clean, cleanStages, CleanStage.Done, CleanProgressSchema.properties);
export const UvProgressSchema = progress(ActionType.Uv, [UvStage.Inspect, UvStage.Pump], UvStage.Done, {
  total_steps: NonNegativeDecimalInteger, confirmed_steps: NonNegativeDecimalInteger,
});
export const WaterProgressSchema = progress(ActionType.Water, [WaterStage.Inspect, WaterStage.PreClean, WaterStage.Source, WaterStage.Aspirate, WaterStage.Target, WaterStage.Dispense], WaterStage.Done, {
  ...batchFields, clean_progress: Type.Optional(Type.Union([CleanProgressSchema, Type.Null()])),
});
export type CleanActionProgress = DeepReadonly<Static<typeof CleanActionProgressSchema>>;
export type UvProgress = DeepReadonly<Static<typeof UvProgressSchema>>;
export type WaterProgress = DeepReadonly<Static<typeof WaterProgressSchema>>;

const nullableClean = Type.Union([CleanProgressSchema, Type.Null()]);
export const AddProgressSchema = progress(ActionType.Add, [AddStage.Inspect, AddStage.PreClean, AddStage.Source, AddStage.Aspirate, AddStage.Target, AddStage.Dispense, AddStage.PostClean], AddStage.Done, {
  ...batchFields, clean_progress: nullableClean,
});
export const DropwiseProgressSchema = progress(ActionType.Dropwise, [DropwiseStage.Inspect, DropwiseStage.Source, DropwiseStage.Aspirate, DropwiseStage.Target, DropwiseStage.Dispense, DropwiseStage.Interval, DropwiseStage.PostClean], DropwiseStage.Done, {
  total_steps: NonNegativeDecimalInteger, delivered_steps: NonNegativeDecimalInteger,
  portion_index: NonNegativeInteger, portion_steps: NonNegativeDecimalInteger,
  portion_delivered_steps: NonNegativeDecimalInteger, batch_index: NonNegativeInteger,
  deadline_at: deadline, clean_progress: nullableClean,
  transfer_progress: Type.Union([TransferProgressSchema, Type.Null()]),
});
export type AddProgress = DeepReadonly<Static<typeof AddProgressSchema>>;
export type DropwiseProgress = DeepReadonly<Static<typeof DropwiseProgressSchema>>;

export const TitrationProgressSchema = progress(ActionType.Titrate, [TitrationStage.Inspect, TitrationStage.Source, TitrationStage.Aspirate, TitrationStage.Target, TitrationStage.Vision, TitrationStage.Refill, TitrationStage.FinalReview, TitrationStage.Residue, TitrationStage.PostClean], TitrationStage.Done, TitrationStateSchema.properties);
export type TitrationProgress = DeepReadonly<Static<typeof TitrationProgressSchema>>;

export const ActionProgressSchema = Type.Union([
  StartupProgressSchema, AddProgressSchema, DropwiseProgressSchema, TitrationProgressSchema,
  CleanActionProgressSchema, WaterProgressSchema, UvProgressSchema, ShakeProgressSchema, WaitProgressSchema,
]);
export const CompletedActionProgressSchema = Type.Union(ActionProgressSchema.anyOf.map((schema) => schema.anyOf[1]));
export type CompletedActionProgress = DeepReadonly<Static<typeof CompletedActionProgressSchema>>;
export type ActionProgress = DeepReadonly<Static<typeof ActionProgressSchema>>;
export type ActionProgressOf<A extends ActionName> = Extract<ActionProgress, { action: A }>;
