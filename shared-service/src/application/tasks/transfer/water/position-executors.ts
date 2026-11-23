import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { waterPositionPolicy } from "./position-execution-policy.js";
import {
  PositionExecutor, type WaterPositionExecutorOptions, type PositionQueryRequest, PositionQueryExecutor,
} from "../../primitives/index.js";

export class WaterPositionExecutor extends PositionExecutor<ActionType.Water> {
  constructor(options: WaterPositionExecutorOptions) { super(options, waterPositionPolicy); }
}

export type WaterPositionQueryRequest = PositionQueryRequest<ActionType.Water>;

export class WaterPositionQueryExecutor extends PositionQueryExecutor<ActionType.Water> {
  constructor(options: WaterPositionExecutorOptions) { super(options, waterPositionPolicy); }
}
