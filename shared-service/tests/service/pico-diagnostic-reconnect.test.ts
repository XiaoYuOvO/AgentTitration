import { expect, it, vi } from "vitest";
import { ByteWriteOutcome } from "../../src/ports/device.js";
import { PicoDiagnosticStartup } from "../../src/infrastructure/runtime/pico-diagnostic-host.js";
import type { RuntimeApplicationContext } from "../../src/infrastructure/runtime/runtime-service-application.js";

const owner = vi.hoisted(() => ({ open: vi.fn(), release: vi.fn() }));
vi.mock("../../src/infrastructure/platform/pico-ownership.js", () => ({ PicoOwnership: { acquire: () => owner } }));
vi.mock("../../src/infrastructure/runtime/runtime-configuration.js", () => ({
  loadRuntimeConfiguration: async () => ({ config: { serial: { device_instance_id: "test" }, calibration: {} }, snapshot: { layout: {} } }),
}));

it("关闭失败后重试旧句柄，再重新打开设备", async () => {
  const events: string[] = [];
  const transport = {
    onBytes: () => () => {}, onClose: () => () => {},
    write: async () => ({ outcome: ByteWriteOutcome.NotWritten, bytes_written: 0, code: "offline" }),
    close: vi.fn().mockImplementationOnce(async () => { events.push("close failed"); throw new Error("close"); })
      .mockImplementation(async () => { events.push("closed"); }),
  };
  owner.open.mockImplementation(async () => { events.push("open"); return transport; });
  const host = await new PicoDiagnosticStartup().start({} as RuntimeApplicationContext);
  host.activate();
  try {
    await vi.waitFor(() => expect(events).toEqual(["open", "close failed", "closed", "open"]), { timeout: 3000 });
    expect(host.snapshot()).toMatchObject({ pico_diagnostic: null, device_ready: false });
  } finally {
    host.stop();
    await host.drain();
  }
  expect(owner.release).toHaveBeenCalledOnce();
});
