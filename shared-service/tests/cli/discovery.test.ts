import { StartupStatus } from "../../../contracts/src/runtime.js";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Discovery } from "../../../contracts/src/runtime.js";
import { readDiscovery } from "../../src/infrastructure/client/discovery.js";

const identity = { canonical_path: "H:\\runtime", volume_id: "volume-1", directory_file_id: "9007199254740993" };
const discovery: Discovery = {
  schema_version: 1, service_instance_id: "11111111-1111-4111-8111-111111111111",
  host: "127.0.0.1", port: 12345, pid: 123, started_at: "2026-01-01T00:00:00Z",
  runtime_identity: identity, api_version: "v1", protocol_version: "AT1", startup_status: StartupStatus.Ready,
};
let runtime: string;

beforeEach(async () => {
  runtime = await mkdtemp(join(import.meta.dirname, ".tmp-discovery-"));
  await mkdir(join(runtime, "discovery"));
});
afterEach(async () => { await rm(runtime, { recursive: true, force: true }); });

async function publish(value: unknown): Promise<void> {
  await writeFile(join(runtime, "discovery", "service.json"), JSON.stringify(value));
}

function read(max_bytes?: number) {
  return readDiscovery({ runtime_directory: runtime, expected_identity: identity, ...(max_bytes === undefined ? {} : { max_bytes }) });
}

describe("发现信息读取", () => {
  it("读取闭合发现信息，并按实际目录身份接受别名", async () => {
    await publish({ ...discovery, startup_status: "read_only", runtime_identity: { ...identity, canonical_path: "H:\\alias" } });
    expect(await read()).toMatchObject({ ok: true, discovery: { startup_status: "read_only" } });
  });

  it.each([
    { ...discovery, extra: true },
    { ...discovery, host: "example.com" },
    { ...discovery, port: "12345" },
    { ...discovery, port: 0 },
    { ...discovery, schema_version: 2 },
    { ...discovery, api_version: "v2" },
    { ...discovery, protocol_version: "AT2" },
    { ...discovery, startup_status: "starting" },
    { ...discovery, runtime_identity: { ...identity, token: "forbidden" } },
  ])("拒绝未知字段、类型转换及不兼容发现信息 %#", async (value) => {
    await publish(value);
    expect(await read()).toEqual({ ok: false, code: "DISCOVERY_INVALID" });
  });

  it("拒绝其他目录身份", async () => {
    await publish({ ...discovery, runtime_identity: { ...identity, directory_file_id: "different" } });
    expect(await read()).toEqual({ ok: false, code: "DIRECTORY_MISMATCH" });
  });

  it("区分缺失、损坏和超限文件", async () => {
    expect(await read()).toEqual({ ok: false, code: "DISCOVERY_UNAVAILABLE" });
    await writeFile(join(runtime, "discovery", "service.json"), "{");
    expect(await read()).toEqual({ ok: false, code: "DISCOVERY_INVALID" });
    await writeFile(join(runtime, "discovery", "service.json"), Buffer.from([0xff]));
    expect(await read()).toEqual({ ok: false, code: "DISCOVERY_INVALID" });
    await publish(discovery);
    expect(await read(10)).toEqual({ ok: false, code: "DISCOVERY_TOO_LARGE" });
  });

  it("取消后不读取发现信息", async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await readDiscovery({ runtime_directory: runtime, expected_identity: identity, signal: controller.signal }))
      .toEqual({ ok: false, code: "TIMEOUT" });
  });
});
