import { open, readdir, realpath } from "node:fs/promises";
import { win32 } from "node:path";
import { Type } from "@sinclair/typebox";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { VisionModelSnapshot } from "../../../../contracts/src/vision-project.js";

const text = Type.String({ minLength: 1, pattern: "\\S" });
const positiveInt32 = Type.Integer({ minimum: 1, maximum: 2147483647 });
const metadata = createValidator(Type.Object({
  name: text, type: text, infer_size: Type.Tuple([positiveInt32, positiveInt32]),
  classes: Type.Record(Type.String(), Type.Object({ id: text, name: text, color: text })),
}));

async function readModelMetadata(path: string): Promise<Omit<VisionModelSnapshot, "model_id">> {
  const file = await open(path, "r");
  try {
    if (!(await file.stat()).isFile() || win32.resolve(await realpath(path)).toLowerCase() !== path.toLowerCase()) throw new Error("模型元数据需要普通文件。");
    const checked = metadata(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await file.readFile())));
    if (!checked.valid) throw new Error("视觉模型元数据无效。");
    const { name, type, infer_size, classes } = checked.value;
    const labels = Object.entries(classes).map(([key, label]) => {
      const class_index = Number(key);
      if (String(class_index) !== key) throw new Error("视觉模型类别索引无效。");
      return { class_index, label_id: label.id, name: label.name, color: label.color };
    }).sort((left, right) => left.class_index - right.class_index);
    return { name, model_type: type, input_size: { width: infer_size[0], height: infer_size[1] }, labels };
  } finally { await file.close(); }
}

export async function scanVisionModelDirectory(directory: string) {
  if (!/^[a-z]:[\\/]/iu.test(directory)) throw new Error("视觉模型目录需要本机绝对路径。");
  const root = win32.resolve(directory);
  if (win32.resolve(await realpath(root)).toLowerCase() !== root.toLowerCase()) throw new Error("视觉模型目录需要本机普通目录。");
  const names = new Map<string, string>();
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:onnx|json)$/iu.test(entry.name)) continue;
    const key = entry.name.toLowerCase();
    if (names.has(key)) throw new Error("模型目录中的文件名重复。");
    names.set(key, entry.name);
  }
  const models = new Map<string, Omit<VisionModelSnapshot, "model_id">>();
  for (const key of [...names.keys()].filter(name => name.endsWith(".onnx")).sort()) {
    const info = names.get(key.slice(0, -5) + ".json");
    if (info) models.set(key, await readModelMetadata(win32.join(root, info)));
  }
  return models;
}
