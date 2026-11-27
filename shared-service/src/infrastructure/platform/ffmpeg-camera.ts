import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

import type { CameraDevice, CameraSource, RawCameraFormat, RawCameraStream } from "../../ports/camera.js";
import { createSharedCameraBuffer } from "./win32-shared-camera.js";

const boundary = "--atframe\r\n";
const delimiter = "\r\n\r\n";
const maxFrame = 8 * 1024 * 1024;
const defaultFormat: RawCameraFormat = { width: 640, height: 480, fps: 30 };

function frameLength(header: string): number {
  const size = /(?:^|\r\n)Content-length: ([1-9][0-9]*)$/i.exec(header);
  const length = Number(size?.[1]);
  if (!header.startsWith(boundary) || !Number.isSafeInteger(length) || length < 4 || length > maxFrame) {
    throw new Error("Invalid camera frame length");
  }
  return length;
}

export async function* readCameraFrames(stream: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  let pending: Buffer = Buffer.alloc(0);
  let length = 0;
  for await (const chunk of stream) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length) {
      if (length === 0) {
        const end = pending.indexOf(delimiter);
        if (end < 0) {
          if (pending.length > 512) throw new Error("Invalid camera frame header");
          break;
        }
        length = frameLength(pending.toString("ascii", 0, end).replace(/^\r\n/, ""));
        pending = pending.subarray(end + delimiter.length);
      }
      if (pending.length < length) break;
      const jpeg = pending.subarray(0, length);
      pending = pending.subarray(length);
      length = 0;
      if (jpeg.readUInt16BE(0) !== 0xffd8 || jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9) {
        throw new Error("Incomplete camera JPEG");
      }
      yield jpeg;
    }
  }
}

export async function* readRawBgrFrames(stream: AsyncIterable<Buffer>, frameBytes: number): AsyncGenerator<Buffer> {
  if (!Number.isSafeInteger(frameBytes) || frameBytes <= 0) throw new RangeError("Invalid raw frame size");
  let frame = Buffer.allocUnsafe(frameBytes);
  let filled = 0;
  for await (const chunk of stream) {
    let offset = 0;
    while (offset < chunk.length) {
      const size = Math.min(chunk.length - offset, frameBytes - filled);
      chunk.copy(frame, filled, offset, offset + size);
      offset += size;
      filled += size;
      if (filled === frameBytes) {
        yield frame;
        frame = Buffer.allocUnsafe(frameBytes);
        filled = 0;
      }
    }
  }
  if (filled) throw new Error("Incomplete raw camera frame");
}

export function directShowDevices(output: string): readonly CameraDevice[] {
  const devices = new Map<string, CameraDevice>();
  const lines = output.split(/\r?\n/);
  for (let index = 0; index + 1 < lines.length; index++) {
    const label = /\[dshow [^\]]+\] "(.+)" \(video\)$/.exec(lines[index]!);
    const identity = /\[dshow [^\]]+\]\s+Alternative name "(.+)"$/.exec(lines[index + 1]!);
    if (label && identity) devices.set(identity[1]!.toLowerCase(), { key: identity[1]!, name: label[1]! });
  }
  return [...devices.values()];
}

export function parseDirectShowMode(output: string): RawCameraFormat {
  const candidates: RawCameraFormat[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /s=(\d+)x(\d+)\s+fps=([0-9]+(?:\.[0-9]+)?)/.exec(line);
    if (!match) continue;
    const width = Number(match[1]), height = Number(match[2]), fps = Math.max(1, Math.round(Number(match[3])));
    if (width > 0 && height > 0) candidates.push({ width, height, fps });
  }
  const preferred = candidates.find(mode => mode.width === 1280 && mode.height === 720 && mode.fps >= 30)
    ?? candidates.find(mode => mode.width === 640 && mode.height === 480 && mode.fps >= 30)
    ?? candidates[0];
  return preferred ?? defaultFormat;
}

export async function* ffmpegFrames(program: string, input: readonly string[], signal: AbortSignal): AsyncGenerator<Buffer> {
  signal.throwIfAborted();
  const child = spawn(program, ["-hide_banner", "-nostdin", "-loglevel", "error", ...input,
    "-map", "0:v:0", "-an", "-c:v", "mjpeg", "-threads", "1", "-q:v", "5", "-flush_packets", "1",
    "-f", "mpjpeg", "-boundary_tag", "atframe", "pipe:1"], { windowsHide: true, signal, stdio: ["ignore", "pipe", "pipe"] });
  let fault: unknown;
  const closed = new Promise<number | null>(resolve => {
    child.on("error", error => { fault = error; });
    child.once("close", resolve);
  });
  child.stderr.resume();
  try {
    yield* readCameraFrames(child.stdout);
    const code = await closed;
    signal.throwIfAborted();
    if (fault || code !== 0) throw fault ?? new Error("FFmpeg capture exited");
  } finally {
    if (child.exitCode === null && !child.killed) child.kill();
    await closed;
  }
}

export async function* ffmpegRawFrames(program: string, input: readonly string[], format: RawCameraFormat, signal: AbortSignal): AsyncGenerator<Buffer> {
  signal.throwIfAborted();
  const child = spawn(program, ["-hide_banner", "-nostdin", "-loglevel", "error", ...input,
    "-map", "0:v:0", "-an", "-pix_fmt", "bgr24", "-f", "rawvideo", "-flush_packets", "1", "pipe:1"],
    { windowsHide: true, signal, stdio: ["ignore", "pipe", "pipe"] });
  let fault: unknown;
  const closed = new Promise<number | null>(resolve => {
    child.on("error", error => { fault = error; });
    child.once("close", resolve);
  });
  child.stderr.resume();
  try {
    yield* readRawBgrFrames(child.stdout, format.width * format.height * 3);
    const code = await closed;
    signal.throwIfAborted();
    if (fault || code !== 0) throw fault ?? new Error("FFmpeg raw capture exited");
  } finally {
    if (child.exitCode === null && !child.killed) child.kill();
    await closed;
  }
}

export async function encodeBgr24ToJpeg(program: string, bgr24: Buffer, format: RawCameraFormat, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  const child = spawn(program, [
    "-hide_banner", "-nostdin", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgr24",
    "-video_size", `${format.width}x${format.height}`, "-i", "pipe:0", "-frames:v", "1", "-c:v", "mjpeg", "-q:v", "5", "-f", "image2pipe", "pipe:1",
  ], { windowsHide: true, ...(signal ? { signal } : {}), stdio: ["pipe", "pipe", "pipe"] });
  const chunks: Buffer[] = [];
  child.stdout.on("data", chunk => chunks.push(Buffer.from(chunk)));
  child.stderr.resume();
  let failure: Error | undefined;
  const done = new Promise<number | null>(resolve => {
    child.once("error", error => { failure = error; });
    child.stdin.once("error", error => { failure = error; });
    child.once("close", resolve);
  });
  child.stdin.end(bgr24);
  const code = await done;
  signal?.throwIfAborted();
  if (failure) throw failure;
  const jpeg = Buffer.concat(chunks);
  if (code !== 0 || jpeg.length < 4 || jpeg.readUInt16BE(0) !== 0xffd8 || jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9) {
    throw new Error("Failed to encode camera preview JPEG");
  }
  return jpeg;
}

export class DirectShowCameraSource implements CameraSource {
  readonly directShowDevice = true;
  constructor(private readonly program: string) {}

  async list(signal: AbortSignal): Promise<readonly CameraDevice[]> {
    const args = ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"];
    let stderr: string;
    try {
      ({ stderr } = await promisify(execFile)(this.program, args, { windowsHide: true, signal, timeout: 3000, maxBuffer: 256 * 1024 }));
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof Error) || !("stderr" in error) || typeof error.stderr !== "string"
        || !/\[dshow [^\]]+\]/.test(error.stderr) || !/Error opening input.*dummy/i.test(error.stderr)) throw error;
      stderr = error.stderr;
    }
    return directShowDevices(stderr);
  }

  async probeMode(key: string, signal: AbortSignal): Promise<RawCameraFormat> {
    const args = ["-hide_banner", "-list_options", "true", "-f", "dshow", "-i", "video=" + key];
    try {
      const { stderr } = await promisify(execFile)(this.program, args, { windowsHide: true, signal, timeout: 3000, maxBuffer: 256 * 1024 });
      return parseDirectShowMode(stderr);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && "stderr" in error && typeof error.stderr === "string") return parseDirectShowMode(error.stderr);
      return defaultFormat;
    }
  }

  async openRaw(key: string, signal: AbortSignal): Promise<RawCameraStream> {
    const format = await this.probeMode(key, signal);
    return {
      format,
      shared: createSharedCameraBuffer(format),
      frames: ffmpegRawFrames(this.program, ["-f", "dshow", "-video_size", `${format.width}x${format.height}`, "-framerate", String(format.fps), "-i", "video=" + key], format, signal),
    };
  }

  frames(key: string, signal: AbortSignal): AsyncIterable<Buffer> {
    return ffmpegFrames(this.program, ["-f", "dshow", "-i", "video=" + key], signal);
  }

  encodeJpeg(bgr24: Buffer, format: RawCameraFormat, signal?: AbortSignal): Promise<Buffer> {
    return encodeBgr24ToJpeg(this.program, bgr24, format, signal);
  }
}
