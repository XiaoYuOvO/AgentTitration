export enum RuntimePathErrorCode {
  InvalidRuntimePath = "INVALID_RUNTIME_PATH",
}
import type { RuntimePath } from "../../ports/platform.js";

export class RuntimePathError extends Error {
  readonly code = RuntimePathErrorCode.InvalidRuntimePath;

  constructor() {
    super("运行目录相对路径无效。");
    this.name = "RuntimePathError";
  }
}

const forbiddenCharacters = /[\p{Cc}<>:"|?*]/u;
const reservedDeviceName = /^(?:CON|PRN|AUX|NUL|(?:COM|LPT)[1-9¹²³])$/iu;

export function normalizeRuntimePath(path: string): RuntimePath {
  const segments = path.split(/[\\/]/u);
  for (const segment of segments) {
    // Windows 也会将扩展名前带空格的设备名按保留名称解析。
    const stem = segment.split(".", 1)[0]!.replace(/ +$/u, "");
    if (segment.length === 0 || segment === "." || segment === ".." || forbiddenCharacters.test(segment)
      || /[ .]$/u.test(segment) || reservedDeviceName.test(stem)) {
      throw new RuntimePathError();
    }
  }
  return segments.join("/");
}
