import { versionIncrement } from "../../../domain/numeric.js";

export enum AddIntakeErrorCode { InvalidState = "invalid_state", InvalidIdentity = "invalid_identity", PreconditionFailed = "precondition_failed" }

export class AddIntakeError extends Error {
  constructor(readonly code: AddIntakeErrorCode) { super(code); this.name = "AddIntakeError"; }
}

export function requireAddIntake(condition: boolean, code = AddIntakeErrorCode.InvalidState): asserts condition { if (!condition) throw new AddIntakeError(code); }

export const nextAddIntakeVersion = versionIncrement(requireAddIntake);
