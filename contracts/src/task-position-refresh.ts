import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { EntityKind, PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { DeviceResource, RequestId } from "./device.js";
import { CorrelationSchema, createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { RecoveryInputSchema } from "./recovery-input.js";
import { SimulationDeviceEntitySchema } from "./simulation-device.js";
import { SimulationTaskEntitySchema } from "./simulation-task.js";

export enum TaskPositionOperation { Refresh = "refresh" }
export const TaskPositionQueryResourceSchema = Type.Union([Type.Literal(DeviceResource.Platform), Type.Literal(DeviceResource.Z)]);
const correlation = Type.Object({ ...CorrelationSchema.properties, task_id: Uuid, action_id: Uuid, unit_id: Uuid,
  operation_id: Uuid, communication_generation: Uuid, pico_request_id: RequestId }, { additionalProperties: false });
const payload = Type.Object({ operation: Type.Literal(TaskPositionOperation.Refresh), mock: Type.Literal(true),
  resource: TaskPositionQueryResourceSchema, service_instance_id: Uuid, communication_generation: Uuid,
  position_operation_id: Uuid, position_commit_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms }, { additionalProperties: false });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([Uuid]), settlement_keys: Type.Tuple([]), changes: Type.Tuple([
  Type.Object({ entity_kind: Type.Literal(EntityKind.Task), entity_id: Uuid, expected_version: PositiveInteger, replacement: SimulationTaskEntitySchema }, { additionalProperties: false }),
  Type.Object({ entity_kind: Type.Literal(EntityKind.Device), entity_id: Uuid, expected_version: PositiveInteger, replacement: SimulationDeviceEntitySchema }, { additionalProperties: false }),
]) };
export const TaskPositionRefreshDraftSchema = Type.Object({ event_type: Type.Literal(JournalEventType.TaskPositionRefreshed), correlation, ...fields, payload }, { additionalProperties: false });
const envelope = createJournalRecordSchema(JournalEventType.TaskPositionRefreshed, Type.Object({ ...payload.properties, ...fields }, { additionalProperties: false }));
export const TaskPositionRefreshRecordSchema = Type.Object({ ...envelope.properties, correlation }, { additionalProperties: false });
export type TaskPositionRefreshDraft = DeepReadonly<Static<typeof TaskPositionRefreshDraftSchema>>;
export type TaskPositionQueryResource = Static<typeof TaskPositionQueryResourceSchema>;
