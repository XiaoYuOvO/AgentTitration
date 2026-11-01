import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { PublicationChainCursor } from "../../src/infrastructure/persistence/publication-chain.js";
import type { PublicationChainSnapshot } from "../../src/infrastructure/persistence/publication-chain.js";
import { encodePublicationRecord, PUBLICATION_CHAIN_LIMITS, PUBLICATION_RECORD_FILE_LIMIT, readPublicationRecord } from "../../src/infrastructure/persistence/publication-record.js";
import type { PublicationRecordBody } from "../../src/infrastructure/persistence/publication-record.js";
import { PublicationReadCode } from "../../src/infrastructure/persistence/publication-types.js";
import type { PublicationManifest } from "../../src/infrastructure/persistence/publication-types.js";

const line = (value: unknown): Buffer => Buffer.from(`${canonicalJson(value)}\n`);
const hash = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
function manifest(index: number): PublicationManifest {
  return { schema_version: 1, generation_id: `${String(index).padStart(8, "0")}-abcd-0000-0000-000000000000`,
    generation_path: `journal/generations/generation-${index}.json`, generation_hash: index.toString(16).padStart(64, "0") };
}
function body(tip: PublicationChainSnapshot, next: PublicationManifest): PublicationRecordBody {
  return { schema_version: 1, publication_seq: tip.publication_seq + 1, previous_publication_hash: tip.publication_hash,
    previous_generation_id: tip.manifest.generation_id, manifest: next };
}
const invalidLinks: { name: string; alter(value: PublicationRecordBody): void }[] = [
  { name: "跳号", alter(value) { value.publication_seq += 1; } },
  { name: "前驱摘要", alter(value) { value.previous_publication_hash = "f".repeat(64); } },
  { name: "前驱代次", alter(value) { value.previous_generation_id = manifest(3).generation_id; } },
  { name: "历史代次复用", alter(value) { value.manifest.generation_id = manifest(0).generation_id.toUpperCase(); } },
  { name: "历史路径复用", alter(value) { value.manifest.generation_path = manifest(0).generation_path.toUpperCase().replaceAll("/", "\\"); } },
];
describe("连续不可变发布记录", () => {
  it("从初始入口连续选择两代并保留初始字节", () => {
    const root = line(manifest(0)), original = Buffer.from(root), cursor = new PublicationChainCursor(root);
    expect(cursor.snapshot()).toEqual({ publication_seq: 0, publication_hash: hash(root), manifest: manifest(0) });
    expect(cursor.nextPath()).toBe("journal/publications/0000000000000001.json");
    const first = encodePublicationRecord(body(cursor.snapshot(), manifest(1))), selected = cursor.consume(first);
    expect(selected).toEqual({ publication_seq: 1, publication_hash: readPublicationRecord(first).publication_hash, manifest: manifest(1) });
    expect(cursor.nextPath()).toBe("journal/publications/0000000000000002.json");
    const second = encodePublicationRecord(body(selected, manifest(2)));
    expect(cursor.consume(second).manifest).toEqual(manifest(2));
    expect(cursor.nextPath()).toBe("journal/publications/0000000000000003.json");
    expect(root).toEqual(original);
  });
  it("摘要覆盖独立构造的五字段规范对象和末尾 LF", () => {
    const root = line(manifest(0)), input = body(new PublicationChainCursor(root).snapshot(), manifest(1));
    const expectedBody = JSON.stringify({ manifest: { generation_hash: input.manifest.generation_hash, generation_id: input.manifest.generation_id,
      generation_path: input.manifest.generation_path, schema_version: 1 }, previous_generation_id: input.previous_generation_id,
      previous_publication_hash: hash(root), publication_seq: 1, schema_version: 1 }) + "\n";
    const record = readPublicationRecord(encodePublicationRecord(input));
    expect(record.publication_hash).toBe(createHash("sha256").update(expectedBody).digest("hex"));
    expect(record.publication_hash).not.toBe(hash(Buffer.from(expectedBody.slice(0, -1))));
  });
  it("损坏记录冻结消费，保留已验证前缀", () => {
    const cursor = new PublicationChainCursor(line(manifest(0)));
    cursor.consume(encodePublicationRecord(body(cursor.snapshot(), manifest(1))));
    const prefix = cursor.snapshot(), valid = encodePublicationRecord(body(prefix, manifest(2))), changed = readPublicationRecord(valid);
    changed.manifest.generation_hash = "f".repeat(64);
    expect(() => cursor.consume(line(changed))).toThrowError(expect.objectContaining({ code: PublicationReadCode.HashMismatch }));
    expect(cursor.snapshot()).toEqual(prefix);
    expect(() => cursor.consume(valid)).toThrowError(expect.objectContaining({ code: PublicationReadCode.HashMismatch }));
    expect(() => cursor.nextPath()).toThrowError(expect.objectContaining({ code: PublicationReadCode.HashMismatch }));
  });
  it.each(invalidLinks)("拒绝$name并保留前缀", ({ alter }) => {
    const cursor = new PublicationChainCursor(line(manifest(0)));
    cursor.consume(encodePublicationRecord(body(cursor.snapshot(), manifest(1))));
    const prefix = cursor.snapshot(), invalid = body(prefix, manifest(2)); alter(invalid);
    expect(() => cursor.consume(encodePublicationRecord(invalid))).toThrowError(expect.objectContaining({ code: PublicationReadCode.InvalidPublicationChain }));
    expect(cursor.snapshot()).toEqual(prefix);
  });
  it("格式或字段不符时保留前缀并冻结，拒绝命名空间冲突", () => {
    const root = line(manifest(0)), input = body(new PublicationChainCursor(root).snapshot(), manifest(1));
    const bytes = encodePublicationRecord(input), record = readPublicationRecord(bytes);
    const rejected = [
      { bytes: Buffer.from(bytes.toString().replace(/\}\n$/u, ',"schema_version":1}\n')), code: PublicationReadCode.InvalidJson },
      { bytes: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]), code: PublicationReadCode.InvalidJson },
      { bytes: Buffer.concat([Buffer.from(" "), bytes]), code: PublicationReadCode.InvalidJson },
      { bytes: bytes.subarray(0, -1), code: PublicationReadCode.InvalidJson },
      { bytes: line({ ...record, extra: true }), code: PublicationReadCode.InvalidSchema },
      { bytes: line({ ...record, manifest: { ...record.manifest, extra: true } }), code: PublicationReadCode.InvalidSchema },
    ];
    for (const invalid of rejected) {
      const cursor = new PublicationChainCursor(root), prefix = cursor.snapshot(), error = expect.objectContaining({ code: invalid.code });
      expect(() => cursor.consume(invalid.bytes)).toThrowError(error);
      expect(cursor.snapshot()).toEqual(prefix);
      expect(() => cursor.consume(bytes)).toThrowError(error);
      expect(() => cursor.nextPath()).toThrowError(error);
    }
    input.manifest.generation_path = "JOURNAL\\PUBLICATIONS\\fake.json";
    expect(() => encodePublicationRecord(input)).toThrowError(expect.objectContaining({ code: PublicationReadCode.InvalidReferences }));
  });
  it("接受实际 1024 项后允许探测第 1025 项，存在时拒绝并冻结", () => {
    const cursor = new PublicationChainCursor(line(manifest(0)));
    for (let sequence = 1; sequence <= PUBLICATION_CHAIN_LIMITS.max_records; sequence += 1) {
      cursor.consume(encodePublicationRecord(body(cursor.snapshot(), manifest(sequence))));
    }
    const prefix = cursor.snapshot();
    expect(prefix.publication_seq).toBe(1024);
    expect(cursor.nextPath()).toBe("journal/publications/0000000000001025.json");
    expect(() => cursor.consume(Buffer.from("present"))).toThrowError(expect.objectContaining({ code: PublicationReadCode.PublicationLimit }));
    expect(cursor.snapshot()).toEqual(prefix);
    expect(() => cursor.nextPath()).toThrowError(expect.objectContaining({ code: PublicationReadCode.PublicationLimit }));
  });
  it("数量和累计字节预算含初始入口，超限时冻结", () => {
    const root = line(manifest(0)), initial = new PublicationChainCursor(root).snapshot();
    const first = encodePublicationRecord(body(initial, manifest(1))), limits = { ...PUBLICATION_CHAIN_LIMITS, max_records: 1 };
    const count = new PublicationChainCursor(root, limits), bytes = new PublicationChainCursor(root, { ...PUBLICATION_CHAIN_LIMITS, max_bytes: root.length + first.length });
    limits.max_records = 2;
    for (const cursor of [count, bytes]) {
      const prefix = cursor.consume(first), second = encodePublicationRecord(body(prefix, manifest(2)));
      expect(cursor.nextPath()).toBe("journal/publications/0000000000000002.json");
      expect(() => cursor.consume(second)).toThrowError(expect.objectContaining({ code: PublicationReadCode.PublicationLimit }));
      expect(cursor.snapshot()).toEqual(prefix);
      expect(() => cursor.nextPath()).toThrowError(expect.objectContaining({ code: PublicationReadCode.PublicationLimit }));
    }
    expect(() => new PublicationChainCursor(root, { ...PUBLICATION_CHAIN_LIMITS, max_bytes: root.length - 1 }))
      .toThrowError(expect.objectContaining({ code: PublicationReadCode.PublicationLimit }));
  });
  it("单项上限在编码与解析边界生效", () => {
    const input = body(new PublicationChainCursor(line(manifest(0))).snapshot(), manifest(1));
    input.manifest.generation_path = `journal/generations/${"x".repeat(PUBLICATION_RECORD_FILE_LIMIT)}.json`;
    expect(() => encodePublicationRecord(input)).toThrowError(expect.objectContaining({ code: PublicationReadCode.PublicationLimit }));
    expect(() => readPublicationRecord(Buffer.alloc(PUBLICATION_RECORD_FILE_LIMIT + 1)))
      .toThrowError(expect.objectContaining({ code: PublicationReadCode.PublicationLimit }));
  });
  it("输入字节和返回副本均不能修改私存链尾", () => {
    const root = line(manifest(0)), cursor = new PublicationChainCursor(root), first = encodePublicationRecord(body(cursor.snapshot(), manifest(1)));
    root.fill(120);
    const selected = cursor.consume(first), second = encodePublicationRecord(body(selected, manifest(2)));
    first.fill(120); selected.manifest.generation_id = manifest(3).generation_id;
    cursor.snapshot().manifest.generation_path = "forged.json";
    expect(cursor.snapshot().manifest).toEqual(manifest(1));
    expect(cursor.consume(second).manifest).toEqual(manifest(2));
  });
});
