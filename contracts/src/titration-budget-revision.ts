import { Type } from "@sinclair/typebox";
import type { Static, TProperties } from "@sinclair/typebox";
import { ClientPurpose, NonNegativeDecimalInteger, PositiveDecimalInteger, PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { createJournalRecordSchema, JournalEventType } from "./journal-schema.js";
import { RecoveryInputSchema } from "./recovery-input.js";
import { TaskEntityChangeSchema } from "./task-commit.js";
import { VisionReadySchema } from "./vision-session.js";

const closed = <P extends TProperties>(properties: P) => Type.Object(properties, { additionalProperties: false });
export const TitrationBudgetRevisionInputSchema = closed({
  task_id: Uuid, expected_task_version: PositiveInteger, expected_plan_revision: PositiveInteger, pause_id: Uuid,
  declared_current_volume_ml: Type.Number({ minimum: 0 }), additional_budget_ml: Type.Number({ exclusiveMinimum: 0 }),
  reason: Type.String({ minLength: 1, maxLength: 512 }), authorization_source: Type.String({ minLength: 1, maxLength: 256 }),
});
const correlation = closed({ purpose: Type.Union([Type.Literal(ClientPurpose.Management), Type.Literal(ClientPurpose.Mcp)]),
  session_id: Uuid, request_id: Uuid, task_id: Uuid, action_id: Uuid, operation_id: Uuid });
const payload = closed({ action_result: Type.Null(), input: TitrationBudgetRevisionInputSchema, new_pause_id: Uuid,
  device_id: Uuid, expected_device_version: PositiveInteger, declared_current_nl: NonNegativeDecimalInteger,
  additional_budget_nl: PositiveDecimalInteger, now_ms: RecoveryInputSchema.properties.now_ms,
  resume: Type.Optional(closed({ ready: VisionReadySchema, dose_epoch: Uuid })) });
const fields = { commit_id: Uuid, input_event_ids: Type.Tuple([]), settlement_keys: Type.Tuple([]),
  changes: Type.Tuple([closed({ ...TaskEntityChangeSchema.properties, expected_version: PositiveInteger })]) };
export const TitrationBudgetRevisionCommitSchema = closed({ event_type: Type.Literal(JournalEventType.BudgetRevisionCommitted), correlation, ...fields, payload });
const record = createJournalRecordSchema(JournalEventType.BudgetRevisionCommitted, closed({ ...payload.properties, ...fields }));
export const TitrationBudgetRevisionRecordSchema = closed({ ...record.properties, correlation });
export type TitrationBudgetRevisionInput = DeepReadonly<Static<typeof TitrationBudgetRevisionInputSchema>>;
export type TitrationBudgetRevisionCommit = DeepReadonly<Static<typeof TitrationBudgetRevisionCommitSchema>>;
