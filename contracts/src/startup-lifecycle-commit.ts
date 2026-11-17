import { Type } from "@sinclair/typebox";
import type { Static, TObject, TProperties, TSchema, TUnion } from "@sinclair/typebox";
import { StartupProgressSchema } from "./action-progress.js";
import { ActionResultSchema } from "./action-decision.js";
import { PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { CorrelationSchema, createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { RecoveryInputSchema } from "./recovery-input.js";
import { TaskEntityChangeSchema } from "./task-commit.js";
import { EntityKind } from "./common.js";
import { RequestId } from "./device.js";
import { SimulationDeviceEntitySchema } from "./simulation-device.js";

export enum StartupLifecycleOperation { Inspect = "inspect", ReserveArm = "reserve_arm", SettleArm = "settle_arm" }
const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
const correlation = closed({ ...Type.Omit(CorrelationSchema, ["unit_id", "communication_generation", "pico_request_id", "member_index"]).properties,
  task_id: Uuid, action_id: Uuid, operation_id: Uuid });
const result = closed({ ...ActionResultSchema.properties, progress: StartupProgressSchema.anyOf[1], evidence_ids: Type.Tuple([]) });
const payload = closed({ operation: Type.Literal(StartupLifecycleOperation.Inspect), action_result: Type.Union([result, Type.Null()]),
  device_id: Uuid, expected_device_version: PositiveInteger, parent_node_id: Uuid, pause_id: Uuid, now_ms: RecoveryInputSchema.properties.now_ms });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([]), settlement_keys: Type.Tuple([]),
  changes: Type.Tuple([closed({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger })]) };
export const StartupInspectionCommitSchema = closed({ event_type: Type.Literal(JournalEventType.StartupLifecycleCommitted), correlation, ...fields, payload });
const envelope = createJournalRecordSchema(JournalEventType.StartupLifecycleCommitted, closed({ ...payload.properties, ...fields }));
export const StartupInspectionRecordSchema = closed({ ...envelope.properties, correlation });
export type StartupInspectionCommit = DeepReadonly<Static<typeof StartupInspectionCommitSchema>>;
const armCorrelation = closed({ ...Type.Omit(CorrelationSchema, ["pico_request_id", "member_index"]).properties,
  task_id: Uuid, action_id: Uuid, unit_id: Uuid, operation_id: Uuid, communication_generation: Uuid });
function armSchemas<const O extends StartupLifecycleOperation.ReserveArm | StartupLifecycleOperation.SettleArm, I extends TSchema, C extends TObject>(operation: O, input_event_ids: I, trace: C) {
  const payload = closed({ operation: Type.Literal(operation), action_result: Type.Null(), parent_node_id: Uuid, arm_node_id: Uuid,
    now_ms: RecoveryInputSchema.properties.now_ms });
  const fields = { commit_id: Uuid, input_event_ids, settlement_keys: Type.Tuple([Type.String({ minLength: 1, maxLength: 256 })]),
    changes: Type.Tuple([closed({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger }),
      closed({ entity_kind: Type.Literal(EntityKind.Device), entity_id: Uuid, expected_version: PositiveInteger, replacement: SimulationDeviceEntitySchema })]) };
  const draft = closed({ event_type: Type.Literal(JournalEventType.StartupLifecycleCommitted), correlation: trace, ...fields, payload });
  const envelope = createJournalRecordSchema(JournalEventType.StartupLifecycleCommitted, closed({ ...payload.properties, ...fields }));
  return { draft, record: closed({ ...envelope.properties, correlation: trace }) };
}
const reserveArm = armSchemas(StartupLifecycleOperation.ReserveArm, Type.Tuple([]), armCorrelation);
const settleArm = armSchemas(StartupLifecycleOperation.SettleArm, Type.Tuple([Uuid]), closed({ ...armCorrelation.properties, pico_request_id: RequestId }));
export const StartupArmReserveCommitSchema = reserveArm.draft, StartupArmReserveRecordSchema = reserveArm.record;
export const StartupArmSettleCommitSchema = settleArm.draft, StartupArmSettleRecordSchema = settleArm.record;
export const StartupLifecycleCommitSchema: TUnion<[typeof StartupInspectionCommitSchema, typeof StartupArmReserveCommitSchema, typeof StartupArmSettleCommitSchema]>
  = Type.Union([StartupInspectionCommitSchema, StartupArmReserveCommitSchema, StartupArmSettleCommitSchema]);
export const StartupLifecycleRecordSchema: TUnion<[typeof StartupInspectionRecordSchema, typeof StartupArmReserveRecordSchema, typeof StartupArmSettleRecordSchema]>
  = Type.Union([StartupInspectionRecordSchema, StartupArmReserveRecordSchema, StartupArmSettleRecordSchema]);
export type StartupArmReserveCommit = DeepReadonly<Static<typeof StartupArmReserveCommitSchema>>;
export type StartupArmSettleCommit = DeepReadonly<Static<typeof StartupArmSettleCommitSchema>>;
export type StartupArmCommit = StartupArmReserveCommit | StartupArmSettleCommit;
export type StartupLifecycleCommit = StartupInspectionCommit | StartupArmCommit;
