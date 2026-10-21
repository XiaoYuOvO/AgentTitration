import { describe, expect, it } from "vitest";
import { normalizeRuntimePath, RuntimePathError } from "../../src/infrastructure/platform/runtime-path.js";

describe("RuntimePath 词法规范化", () => {
  it.each([
    ["state/manifest.json", "state/manifest.json"],
    ["state\\manifest.json", "state/manifest.json"],
    ["State\\Runs/Manifest.JSON", "State/Runs/Manifest.JSON"],
    [".env", ".env"],
    [".CON", ".CON"],
    ["cache/.COM1.txt", "cache/.COM1.txt"],
    [".hidden\\.cache/item.json", ".hidden/.cache/item.json"],
    ["cache/..draft", "cache/..draft"],
    ["notes/a..b", "notes/a..b"],
    ["COM10\\LPT10.txt", "COM10/LPT10.txt"],
    ["COM0/LPT0.txt", "COM0/LPT0.txt"],
    ["COM¹0/LPT²0.txt", "COM¹0/LPT²0.txt"],
    ["conifer/nulldata.txt", "conifer/nulldata.txt"],
    [" leading/file name.txt", " leading/file name.txt"],
    [".publication-backup-UUID", ".publication-backup-UUID"],
    ["设备\\结果.JSON", "设备/结果.JSON"],
  ] as const)("将合法相对路径 %j 规范为 %j", (input, expected) => {
    expect(normalizeRuntimePath(input)).toBe(expected);
  });

  it("保留大小写及 Unicode 文本差异", () => {
    expect(normalizeRuntimePath("Runs\\Result.JSON")).not.toBe(normalizeRuntimePath("runs/result.json"));
    expect(normalizeRuntimePath("résumé/file")).not.toBe(normalizeRuntimePath("re\u0301sume\u0301/file"));
  });

  it.each([
    "", "/", "\\", "a/", "a\\", "a//b", "a\\\\b", "a/\\b", "a\\/b",
    "/etc/file", "\\root", "C:\\runtime\\file", "C:/file", "C:file", "c:",
    "\\\\server\\share\\file", "//server/share", "\\\\?\\C:\\file", "\\\\.\\pipe\\name",
    ".", "..", "./file", "../file", "a/./b", "a/../b", "a\\.\\b", "a\\..\\b",
    "a ", "a.", "a...", "a /b", "a./b", "a\\b ", "a\\b.",
    "a:b", "file.txt:stream", "file.txt::$DATA", "file://host/path",
    "a<b", "a>b", "a\"b", "a|b", "a?b", "a*b",
  ])("拒绝危险路径 %j，且不预先消去路径段", (path) => {
    expect(() => normalizeRuntimePath(path)).toThrowError(RuntimePathError);
  });

  it("拒绝任一路径段中的控制字符", () => {
    const controls = [
      ...Array.from({ length: 32 }, (_, code) => code),
      ...Array.from({ length: 33 }, (_, index) => 127 + index),
    ];
    for (const code of controls) {
      const character = String.fromCharCode(code);
      expect(() => normalizeRuntimePath(`safe/a${character}b/file`)).toThrowError(RuntimePathError);
    }
  });

  it.each([
    "CON", "PRN", "AUX", "NUL",
    ...Array.from({ length: 9 }, (_, index) => `COM${index + 1}`),
    ...Array.from({ length: 9 }, (_, index) => `LPT${index + 1}`),
    "COM¹", "COM²", "COM³", "LPT¹", "LPT²", "LPT³",
  ])("拒绝设备名 %s 的大小写和扩展名形式", (name) => {
    for (const path of [
      name, name.toLowerCase(), `Root/${name}.txt`, `Root\\${name.toLowerCase()}.backup.json`,
      `${name} .txt`, `Root/${name}   .json`,
    ]) {
      expect(() => normalizeRuntimePath(path)).toThrowError(RuntimePathError);
    }
  });

  it("无效路径返回稳定错误类型与错误码", () => {
    expect(() => normalizeRuntimePath("../outside")).toThrowError(expect.objectContaining({
      name: "RuntimePathError", code: "INVALID_RUNTIME_PATH", message: "运行目录相对路径无效。",
    }));
  });
});
