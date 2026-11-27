import { Type } from "@sinclair/typebox";
import { Sha256 } from "../../../../contracts/src/common.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { PublicationSourceExpectation } from "../../ports/platform.js";
import { FILE_SESSION_LIMITS } from "./file-session-protocol.js";
import { normalizeRuntimePath, RuntimePathError } from "./runtime-path.js";

const validateSource = createValidator(Type.Object({
  byte_length: Type.Integer({ minimum: 0, maximum: FILE_SESSION_LIMITS.read_bytes }), sha256: Sha256,
}, { additionalProperties: false }));

import { artifactCleanupTask, isLabExportPath } from "../artifact-cleanup-path.js";

export class FileSessionPath {
  private constructor(readonly parent: readonly string[], readonly name: string) {}

  static cleanup(raw: string): FileSessionPath {
    return artifactCleanupTask(raw) ? this.parse(raw) : this.retiredJournal(raw);
  }

  static removable(raw: string): FileSessionPath {
    return isLabExportPath(raw) || /^diagnostics\/incidents-[01]\.json$/u.test(raw) ? this.parse(raw) : this.cleanup(raw);
  }

  static retiredJournal(raw: string): FileSessionPath {
    if (!/^journal\/(?:baselines\/)?[a-z0-9-]+\.jsonl$/iu.test(raw)) throw new RuntimePathError();
    return this.parse(raw);
  }

  static parse(raw: string): FileSessionPath {
    const segments = normalizeRuntimePath(raw).split("/");
    if (segments.length > FILE_SESSION_LIMITS.path_segments || segments.some((segment) => segment.length > 255)) {
      throw new RuntimePathError();
    }
    return new FileSessionPath(segments.slice(0, -1), segments.at(-1)!);
  }
}

export type FilePublicationPaths = Readonly<{
  source: FileSessionPath; target: FileSessionPath; expected?: PublicationSourceExpectation;
}>;

export function parsePublicationPaths(sourcePath: string, targetPath: string, expectedSource: unknown): FilePublicationPaths {
  const source = FileSessionPath.parse(sourcePath), target = FileSessionPath.parse(targetPath);
  if (source.parent.join("/") !== target.parent.join("/") || source.name.toLowerCase() === target.name.toLowerCase()) {
    throw new RuntimePathError();
  }
  if (expectedSource === undefined) return { source, target };
  const checked = validateSource(expectedSource);
  if (!checked.valid) throw new RuntimePathError();
  return { source, target, expected: checked.value };
}
