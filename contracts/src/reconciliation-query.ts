import { Type, type Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Timestamp, Uuid, type DeepReadonly } from "./common.js";
import { DeviceResource, ReferenceResourceSchema, StateResourceSchema } from "./device.js";
import { SimulationInventorySchema } from "./inventory.js";
import { PageCursorSchema, PageInputSchema } from "./layout-query.js";
import { SimulationDeviceSchema } from "./simulation-device.js";
import { TaskStatusSchema } from "./task-state.js";

export enum ReconciliationScope { Open = "open", Resolved = "resolved", All = "all" }
export enum ReconciliationStatus { Open = "open", Resolved = "resolved" }
export enum ReconciliationItemKind {
  Stopped = "stopped", AxisReference = "axis_reference", ValveState = "valve_state", SyringeContents = "syringe_contents",
  TargetContents = "target_contents", SourceStock = "source_stock", HistoricalEffect = "historical_effect",
}
export enum ReconciliationBasis { OperatorDeclared = "operator_declared", DeviceVerified = "device_verified" }
export enum HistoricalEffectDisposition {
  OperatorAccounted = "operator_accounted",
  UnreconstructableAcknowledged = "unreconstructable_acknowledged",
}
export const HistoricalEffectObservationSchema = Type.Object({
  kind: Type.Literal(ReconciliationItemKind.HistoricalEffect), operation_id: Uuid,
  basis: Type.Literal(ReconciliationBasis.OperatorDeclared), disposition: Type.Enum(HistoricalEffectDisposition),
  observed_at: Timestamp, note: Type.String({ minLength: 1, maxLength: 1024 }), evidence_ids: Type.Tuple([]),
}, { additionalProperties: false });
const stoppedObservation = Type.Object({
  kind: Type.Literal(ReconciliationItemKind.Stopped), resource_id: StateResourceSchema, stopped: Type.Literal(true),
  basis: Type.Literal(ReconciliationBasis.DeviceVerified), observed_at: Timestamp,
  note: Type.String({ minLength: 1, maxLength: 1024 }), evidence_ids: Type.Tuple([Uuid]),
}, { additionalProperties: false });
const sourceStockObservation = Type.Object({
  kind: Type.Literal(ReconciliationItemKind.SourceStock), source_id: Uuid, batch_id: Type.Union([Uuid, Type.Null()]),
  declared_volume_ml: Type.Number({ minimum: 0 }), basis: Type.Literal(ReconciliationBasis.OperatorDeclared),
  observed_at: Timestamp, note: Type.String({ minLength: 1, maxLength: 1024 }), evidence_ids: Type.Tuple([]),
}, { additionalProperties: false });
export enum ReferenceDisposition { ReestablishBeforeMotion = "reestablish_before_motion" }
const declaration = { basis: Type.Literal(ReconciliationBasis.OperatorDeclared), observed_at: Timestamp,
  note: Type.String({ minLength: 1, maxLength: 1024 }), evidence_ids: Type.Tuple([]) };
const syringe = Type.Literal(DeviceResource.Syringe);
const axisDisposition = Type.Object({ ...declaration, kind: Type.Literal(ReconciliationItemKind.AxisReference), resource_id: ReferenceResourceSchema,
  reference_disposition: Type.Literal(ReferenceDisposition.ReestablishBeforeMotion) }, { additionalProperties: false });
const valveDisposition = Type.Object({ ...declaration, kind: Type.Literal(ReconciliationItemKind.ValveState), resource_id: Type.Literal(DeviceResource.Valve),
  reference_disposition: Type.Literal(ReferenceDisposition.ReestablishBeforeMotion) }, { additionalProperties: false });
const emptySyringe = Type.Object({ ...declaration, kind: Type.Literal(ReconciliationItemKind.SyringeContents), resource_id: syringe,
  volume_ml: Type.Literal(0), source: Type.Null() }, { additionalProperties: false });
const targetContents = Type.Object({ ...declaration, kind: Type.Literal(ReconciliationItemKind.TargetContents), tube_id: NonNegativeInteger,
  declared_current_volume_ml: Type.Number({ minimum: 0 }) }, { additionalProperties: false });
export const ReconciliationObservationSchema = Type.Union([HistoricalEffectObservationSchema, stoppedObservation, sourceStockObservation,
  axisDisposition, valveDisposition, emptySyringe, targetContents]);
export type ReconciliationObservation = DeepReadonly<Static<typeof ReconciliationObservationSchema>>;
const savedObservation = Type.Object({ observation: ReconciliationObservationSchema, event_id: Uuid,
  device_state_version: Type.Optional(PositiveInteger), service_instance_id: Type.Optional(Uuid) }, { additionalProperties: false });
export type SavedReconciliationObservation = DeepReadonly<Static<typeof savedObservation>>;
const nullableId = Type.Union([Uuid, Type.Null()]);
const item = Type.Union([
  Type.Object({ kind: Type.Literal(ReconciliationItemKind.Stopped), resource_id: StateResourceSchema,
    evidence_id: Type.Optional(Uuid) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal(ReconciliationItemKind.AxisReference), resource_id: ReferenceResourceSchema }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal(ReconciliationItemKind.ValveState), resource_id: Type.Literal(DeviceResource.Valve) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal(ReconciliationItemKind.SyringeContents), resource_id: Type.Literal(DeviceResource.Syringe) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal(ReconciliationItemKind.TargetContents), tube_id: NonNegativeInteger }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal(ReconciliationItemKind.SourceStock), source_id: Uuid, batch_id: nullableId }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal(ReconciliationItemKind.HistoricalEffect), operation_id: Uuid }, { additionalProperties: false }),
]);
const summary = Type.Object({ reconciliation_id: Uuid, version: PositiveInteger, device_id: Uuid, device_state_version: PositiveInteger,
  status: Type.Enum(ReconciliationStatus) }, { additionalProperties: false });
export type ReconciliationSummary = DeepReadonly<Static<typeof summary>>;
export const ReconciliationPageSchema = Type.Object({ items: Type.Array(summary),
  next_cursor: Type.Union([PageCursorSchema, Type.Null()]) }, { additionalProperties: false });
export const ReconciliationCaseSchema = Type.Object({ ...summary.properties, device: SimulationDeviceSchema,
  tasks: Type.Array(Type.Object({ task_id: Uuid, task_version: PositiveInteger, status: TaskStatusSchema }, { additionalProperties: false })),
  inventories: Type.Array(SimulationInventorySchema),
  operations: Type.Array(Type.Object({ operation_id: Uuid, event_id: nullableId, request_id: nullableId, task_id: nullableId,
    resolved_by: Type.Optional(Uuid) }, { additionalProperties: false })),
  observations: Type.Array(savedObservation), remaining_items: Type.Array(item),
  stop_event_id: Type.Optional(Uuid), system_state_event_id: Type.Optional(Uuid),
}, { additionalProperties: false });
export const ReconciliationGetInputSchema = Type.Object({ reconciliation_id: Uuid }, { additionalProperties: false });
export const ReconciliationListInputSchema = Type.Object({ scope: Type.Optional(Type.Enum(ReconciliationScope)), ...PageInputSchema.properties },
  { additionalProperties: false });
export type ReconciliationItem = DeepReadonly<Static<typeof item>>;
export type ReconciliationCase = DeepReadonly<Static<typeof ReconciliationCaseSchema>>;
export type ReconciliationPage = DeepReadonly<Static<typeof ReconciliationPageSchema>>;
export type ReconciliationGetInput = DeepReadonly<Static<typeof ReconciliationGetInputSchema>>;
export type ReconciliationListInput = DeepReadonly<Static<typeof ReconciliationListInputSchema>>;
