import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { CameraCapture } from "../../src/application/camera-capture.js";
import { ServiceCameras } from "../../src/application/service-cameras.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { CameraPixelFormat } from "../../../contracts/src/usb-camera.js";
import { DirectShowCameraSource, directShowDevices, ffmpegFrames, readCameraFrames, readRawBgrFrames } from "../../src/infrastructure/platform/ffmpeg-camera.js";
import { createSharedCameraBuffer } from "../../src/infrastructure/platform/win32-shared-camera.js";

describe("USB 摄像头采集", () => {
  it("以设备身份区分同名相机，并忽略音频输入", () => {
    expect(directShowDevices([
      '[dshow @ 0] "USB Camera" (video)', '[dshow @ 0]   Alternative name "device-a"',
      '[dshow @ 0] "USB Camera" (video)', '[dshow @ 0]   Alternative name "device-b"',
      '[dshow @ 0] "Microphone" (audio)', '[dshow @ 0]   Alternative name "device-c"',
    ].join("\n"))).toEqual([{ key: "device-a", name: "USB Camera" }, { key: "device-b", name: "USB Camera" }]);
  });

  it("按声明长度拼接分片 JPEG", async () => {
    async function* stream() {
      yield Buffer.from("--atframe\r\nContent-type: image/jpeg\r\nContent-len");
      yield Buffer.concat([Buffer.from("gth: 4\r\n\r\n"), Buffer.from([0xff, 0xd8])]);
      yield Buffer.from([0xff, 0xd9]);
    }
    const frames: Buffer[] = [];
    for await (const frame of readCameraFrames(stream())) frames.push(frame);
    expect(frames).toEqual([Buffer.from([0xff, 0xd8, 0xff, 0xd9])]);
  });

  it("跨输入块组装多张原始帧并识别截断的末帧", async () => {
    async function* stream() {
      yield Buffer.from([1]);
      yield Buffer.from([2, 3, 4, 5, 6, 7]);
    }
    const frames = readRawBgrFrames(stream(), 3);
    expect((await frames.next()).value).toEqual(Buffer.from([1, 2, 3]));
    expect((await frames.next()).value).toEqual(Buffer.from([4, 5, 6]));
    await expect(frames.next()).rejects.toThrow("Incomplete raw camera frame");
  });

  it.runIf(!!process.env.AT_CAMERA_TEST_FFMPEG)("真实 FFmpeg 输出供高速视觉端与慢速预览共用", async () => {
    let opens = 0;
    const camera = new CameraCapture(signal => {
      opens++;
      return ffmpegFrames(process.env.AT_CAMERA_TEST_FFMPEG!, ["-re", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30"], signal);
    });
    async function vision(count: number) {
      const sequences: number[] = [];
      for (let index = 0; index < count; index++) {
        const frame = await camera.next(sequences.at(-1) ?? 0);
        expect(frame).toBeDefined();
        sequences.push(frame!.sequence);
      }
      return sequences;
    }
    async function previews() {
      let sequence = 0;
      for (let index = 0; index < 4; index++) {
        const frame = await camera.next(sequence);
        expect(frame).toBeDefined();
        expect(frame!.sequence).toBeGreaterThan(sequence);
        expect(frame!.jpeg.length).toBeGreaterThan(2048);
        frame!.jpeg.toString("base64");
        sequence = frame!.sequence;
        await delay(240);
      }
    }
    try {
      const start = performance.now();
      const [frames] = await Promise.all([vision(30), previews()]);
      const span = frames.at(-1)! - frames[0]!;
      expect(span).toBeLessThan(38);
      expect(performance.now() - start).toBeLessThan(2500);
      expect(opens).toBe(1);
    } finally {
      camera.stop();
      await camera.closed;
    }
    expect(await camera.next(0)).toBeUndefined();
  }, 5000);

  it.runIf(!!process.env.AT_CAMERA_TEST_OBS)("OBS 的 Windows 采集在预览并发时维持视觉帧率", async () => {
    const source = new DirectShowCameraSource(process.env.AT_CAMERA_TEST_FFMPEG!);
    const matches = (await source.list(AbortSignal.timeout(4000))).filter(entry => entry.name === process.env.AT_CAMERA_TEST_OBS);
    expect(matches).toHaveLength(1);
    let opens = 0;
    const cameras = new ServiceCameras({
      list: async () => matches,
      frames(key, signal) { opens++; return source.frames(key, signal); },
    }, { initial: [], save: async () => true }, randomUUID, () => true);
    const { items: [row] } = await cameras.list(ClientPurpose.Management);
    const camera_id = row!.camera_id;
    await cameras.settings(camera_id, { name: row!.name, agent_visible: true, expected_version: 1 }, () => true);
    const camera = await cameras.acquireVision(camera_id);
    expect(camera).toBeDefined();
    let sequence = 0;
    async function measure(duration: number) {
      const start = performance.now(), intervals: number[] = [];
      let previous = start;
      while (performance.now() - start < duration) {
        const frame = await camera!.next(sequence);
        expect(frame).toBeDefined();
        sequence = frame!.sequence;
        intervals.push(frame!.received_ms - previous);
        previous = frame!.received_ms;
      }
      return { frames: intervals.length, max_interval_ms: Math.max(...intervals), fps: intervals.length * 1000 / (performance.now() - start) };
    }
    let previews = 0;
    let active = true;
    async function preview() {
      let previous = 0;
      while (active) {
        const frame = await cameras.snapshot(camera_id, ClientPurpose.Mcp, () => true);
        expect("error" in frame).toBe(false);
        if ("error" in frame) return;
        expect(frame.sequence).toBeGreaterThan(previous);
        previous = frame.sequence;
        previews++;
        await delay(200);
      }
    }
    try {
      const first = await camera!.next(0);
      expect(first).toBeDefined();
      sequence = first!.sequence;
      const baseline = await measure(1800);
      const slow = preview();
      let concurrent;
      try { concurrent = await measure(1800); } finally { active = false; await slow; }
      console.log({ baseline, concurrent, previews, opens });
      expect(concurrent.fps).toBeGreaterThan(baseline.fps * 0.85);
      expect(concurrent.max_interval_ms).toBeLessThan(Math.max(250, baseline.max_interval_ms * 2));
      expect(previews).toBeGreaterThan(4);
      expect(opens).toBe(1);
    } finally {
      camera?.release();
      await cameras.stop();
    }
  }, 9000);

  it("在未验收的相机上保留目录并拒绝并发预览，释放后恢复", async () => {
    const cameras = new ServiceCameras({
      list: async () => [{ key: "camera", name: "Test" }],
      async *frames(_key, signal) {
        while (!signal.aborted) {
          yield Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
          await delay(5);
        }
      },
    }, { initial: [], save: async () => true }, randomUUID);
    try {
      const { items: [row] } = await cameras.list(ClientPurpose.Management);
      const cameraId = row!.camera_id;
      await cameras.settings(cameraId, { name: "Test", agent_visible: true, expected_version: 1 }, () => true);
      const lease = await cameras.acquireVision(cameraId);
      expect(lease).toBeDefined();
      expect(await cameras.list(ClientPurpose.Mcp)).toMatchObject({ items: [{ camera_id: cameraId, state: "busy" }] });
      expect(await cameras.snapshot(cameraId, ClientPurpose.Mcp, () => true)).toMatchObject({ error: { details: { camera_state: "busy" } } });
      lease!.release();
      expect(await cameras.snapshot(cameraId, ClientPurpose.Mcp, () => true)).toMatchObject({ camera_id: cameraId });
    } finally { await cameras.stop(); }
  });

  it("共享内存摄像头提供 BGR24 描述符，并按需为快照编码 JPEG", async () => {
    const format = { width: 4, height: 2, fps: 30 };
    const shared = createSharedCameraBuffer(format);
    const sampleFrame = Buffer.alloc(format.width * format.height * 3, 0x2a);
    const cameraId = randomUUID();
    const expectedDescriptor = shared.descriptor(cameraId);
    expect(expectedDescriptor).toMatchObject({ camera_id: cameraId, pixel_format: CameraPixelFormat.Bgr24, width: 4, height: 2, fps: 30, stride: 12, slot_count: 3, slot_bytes: 24, header_bytes: 64 });
    expect(shared.write(sampleFrame, 1_700_000_000_000)).toBe(1);
    expect(shared.latest()?.bgr24.equals(sampleFrame)).toBe(true);
    shared.close();

    let started!: () => void;
    const encoding = new Promise<void>(resolve => { started = resolve; });
    let encoded = 0, opened = 0;
    const cameras = new ServiceCameras({
      list: async () => [{ key: "raw-cam", name: "Raw USB" }],
      async openRaw(_key, signal) {
        opened++;
        return {
          format,
          shared: createSharedCameraBuffer(format),
          frames: (async function* () {
            while (!signal.aborted) {
              yield sampleFrame;
              await delay(5);
            }
          })(),
        };
      },
      async encodeJpeg(bgr24, _format, signal) {
        expect(bgr24.equals(sampleFrame)).toBe(true);
        encoded++;
        if (encoded === 1) {
          started();
          await delay(3000, null, { signal });
        }
        return Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
      },
    }, { initial: [], save: async () => true }, () => cameraId);

    try {
      await cameras.list(ClientPurpose.Management);
      await cameras.settings(cameraId, { name: "Raw USB", agent_visible: true, expected_version: 1 }, () => true);
      const lease = await cameras.acquireVision(cameraId);
      expect(lease?.stream).toMatchObject({ camera_id: cameraId, pixel_format: CameraPixelFormat.Bgr24, width: 4, height: 2 });
      expect(encoded).toBe(0);
      const cancel = new AbortController();
      const first = cameras.snapshot(cameraId, ClientPurpose.Mcp, () => true, cancel.signal);
      await encoding;
      expect(await cameras.snapshot(cameraId, ClientPurpose.Mcp, () => true)).toMatchObject({ error: { details: { camera_state: "busy" } } });
      cancel.abort();
      expect(await first).toHaveProperty("error");
      const snapshot = await cameras.snapshot(cameraId, ClientPurpose.Mcp, () => true);
      expect(snapshot).toMatchObject({ camera_id: cameraId });
      expect(encoded).toBe(2);
      expect(await lease!.next("sequence" in snapshot ? snapshot.sequence : 0)).toBeDefined();
      expect(opened).toBe(1);
      lease!.release();
    } finally { await cameras.stop(); }
  });
});
import { randomUUID } from "node:crypto";
