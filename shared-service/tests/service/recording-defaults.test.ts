import { describe, expect, it } from "vitest";
import { INITIAL_RUNTIME_PATHS, PublicServiceConfigSchema, ServiceConfigSchema } from "../../../contracts/src/service-config.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { VisionCodec, VisionPreset, visionCapabilities } from "../../../contracts/src/vision-project.js";
import { previewVisionProject } from "../../src/domain/vision-project-validation.js";
import { createInitialRuntimeBundle } from "../../src/infrastructure/runtime/initial-runtime-bundle.js";
import { RuntimeConfigReload } from "../../src/infrastructure/runtime/runtime-config-reload.js";
import { FileStatus, type FileHandle, type FileResult } from "../../src/ports/platform.js";
import { createAcceptanceResourcesFixture } from "../fixtures/acceptance-resources.js";

const validPublicConfig = createValidator(PublicServiceConfigSchema);

describe("可配置默认录制参数与热重载", () => {
  it("校验 media.recording_defaults，透出至能力发现并应用于项目预览", () => {
    const bundle = createInitialRuntimeBundle();
    const customRecording = {
      save_video: true,
      save_images: true,
      image_interval_frames: 25,
      recorder: { codec: VisionCodec.Libx264, preset: VisionPreset.Fast, gop: 60, bitrate_kb: 3500 },
    };
    const configured = {
      ...bundle.config,
      vision: { ...bundle.config.vision, launch_in_mock: true },
      media: { ...bundle.config.media, recording_defaults: customRecording },
    };
    expect(createValidator(ServiceConfigSchema)(configured).valid).toBe(true);
    expect(validPublicConfig({
      config_revision: 1, schema_version: configured.schema_version, devices: configured.devices,
      calibration: configured.calibration, actions: configured.actions, timeouts: configured.timeouts,
      limits: configured.limits, persistence: configured.persistence, access: configured.access,
      data: { simulation_device_id: configured.data.simulation_device_id, format_version: configured.data.format_version },
      serial: { baud_rate: configured.serial.baud_rate, device_configured: false },
      vision: { executable_configured: false, working_directory_configured: false, model_directory_configured: false, launch_in_mock: true },
      media: { video_encoder_configured: false, recording_defaults: customRecording },
      editors: { xlsx_executable_configured: false },
    }).valid).toBe(true);

    expect(visionCapabilities(customRecording).recording_defaults).toEqual(customRecording);
    const { project, models } = (() => {
      const resources = createAcceptanceResourcesFixture();
      return { project: resources.projects[0]!, models: resources.models };
    })();
    const preview = previewVisionProject({
      schema_version: 1, name: "使用服务默认录制", end_points: project.content.end_points,
    }, models, customRecording);
    expect(preview.valid).toBe(true);
    if (preview.valid) expect(preview.value.content.recording).toEqual(customRecording);
  });

  it("热重载允许更新 media.recording_defaults", async () => {
    const current = createInitialRuntimeBundle().config;
    const updatedRecording = {
      save_video: false,
      save_images: true,
      image_interval_frames: 15,
      recorder: { codec: VisionCodec.H264Nvenc, preset: VisionPreset.Medium, gop: 45, bitrate_kb: 4000 },
    };
    const nextConfig = { ...current, media: { ...current.media, recording_defaults: updatedRecording } };
    const handle: FileHandle = { id: Symbol("config") };
    const bytes = Buffer.from(JSON.stringify(nextConfig), "utf8");
    const reload = new RuntimeConfigReload({
      async open(path): Promise<FileResult<FileHandle>> {
        if (path !== INITIAL_RUNTIME_PATHS.config) throw new Error(`Unexpected path: ${path}`);
        return { status: FileStatus.Ok, value: handle };
      },
      async read(): Promise<FileResult<{ bytes: Uint8Array; eof: boolean }>> {
        return { status: FileStatus.Ok, value: { bytes, eof: true } };
      },
      async close(): Promise<FileResult<void>> {
        return { status: FileStatus.Ok, value: undefined };
      },
    }, current, () => {});

    const prepared = await reload.prepare(1);
    expect(typeof prepared).toBe("function");
    if (typeof prepared !== "function") throw new Error(JSON.stringify(prepared));
    const receipt = prepared();
    expect(receipt).toEqual({ config_revision: 2, changed: true });
    expect(current.media.recording_defaults).toEqual(updatedRecording);
  });
});
