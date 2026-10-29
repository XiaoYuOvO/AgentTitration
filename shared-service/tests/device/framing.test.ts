import { FrameKind, FrameParseKind } from "../../src/ports/device.js";
import { describe, expect, it } from "vitest";
import type { FrameParseResult, WireFrame } from "../../src/ports/device.js";
import { crc16CcittFalse } from "../../src/infrastructure/device/crc16.js";
import { encodeFrame, FrameDecoder } from "../../src/infrastructure/device/framing.js";

const ping: WireFrame = { kind: FrameKind.Q, id: 1, code: "PING", data: "-" };
const frameResult = (frame: WireFrame): FrameParseResult => ({ kind: FrameParseKind.Frame, frame });
const raw = (body: string, ending = "\n") => Buffer.from(
  `${body}*${crc16CcittFalse(Buffer.from(body)).toString(16).toUpperCase().padStart(4, "0")}${ending}`,
);
const decode = (bytes: Uint8Array, limit = 4096) => [...new FrameDecoder(limit).push(bytes)];

describe("CRC-16/CCITT-FALSE", () => {
  it("符合标准向量和空输入初值", () => {
    expect(crc16CcittFalse(Buffer.from("123456789"))).toBe(0x29b1);
    expect(crc16CcittFalse(new Uint8Array())).toBe(0xffff);
  });
});

describe("AT1 编码与信封", () => {
  it("只输出 ASCII、大写四位 CRC 和 LF", () => {
    const encoded = encodeFrame(ping, 4096);
    expect(Buffer.from(encoded).toString()).toMatch(/^AT1\|Q\|1\|PING\|-\*[0-9A-F]{4}\n$/);
    expect(decode(encoded)).toEqual([frameResult(ping)]);
  });

  it.each<WireFrame>([
    { kind: FrameKind.Q, id: 0, code: "SYNC", data: "a".repeat(32) },
    { kind: FrameKind.A, id: 2_147_483_647, code: "REGISTERED", data: "-" },
    { kind: FrameKind.R, id: 0, code: "OK", data: "NONE,N,SW,a.at-sim_1" },
    { kind: FrameKind.E, id: 0, code: "ERROR", data: "BAD_FRAME,?,2,1" },
    { kind: FrameKind.E, id: 3, code: "MEMBER", data: "0,PMOVE,TERMINAL,NOT_STARTED,NONE,N,SW" },
    { kind: FrameKind.Q, id: 1, code: "UNKNOWN_OPERATION", data: "+3,bad;field.count" },
  ])("保留合法信封及原始 data：$kind/$code", (frame) => {
    expect(decode(encodeFrame(frame, 4096))).toEqual([frameResult(frame)]);
  });

  it.each([
    { ...ping, id: -1 }, { ...ping, id: 1.5 }, { ...ping, id: 2_147_483_648 },
    { ...ping, id: 0 }, { ...ping, code: "SYNC" }, { ...ping, code: "BAD|CODE" },
    { ...ping, data: "" }, { ...ping, data: "中文" }, { ...ping, data: "a|b" },
    { ...ping, data: "a*b" }, { ...ping, data: "a\nb" }, { ...ping, data: "a\rb" },
  ])("编码前拒绝损坏信封和注入分隔符", (frame) => {
    expect(() => encodeFrame(frame, 4096)).toThrow(TypeError);
  });

  it.each(["\n", "\r", "\r\n", "\u2028", "\u2029"])("编码入口拒绝尾行分隔符：%j", (ending) => {
    expect(() => encodeFrame({ ...ping, code: `PING${ending}` }, 4096)).toThrow(TypeError);
    expect(() => encodeFrame({ ...ping, data: `-${ending}` }, 4096)).toThrow(TypeError);
  });

  it("接收编号前导零并规范化，操作参数仍保持原文", () => {
    expect(decode(raw("AT1|Q|0001|PMOVE|SYRINGE,-0,0,1,1,1000"))).toEqual([
      frameResult({ kind: FrameKind.Q, id: 1, code: "PMOVE", data: "SYRINGE,-0,0,1,1,1000" }),
    ]);
  });

  it.each([
    "AT2|Q|1|PING|-", "AT1|X|1|PING|-", "AT1|Q|+1|PING|-", "AT1|Q|-0|SYNC|x",
    "AT1|Q|1.0|PING|-", "AT1|Q|2147483648|PING|-", "AT1|Q|0|PING|-",
    "AT1|A|0|REGISTERED|-", "AT1|Q|1|PING|", "AT1|Q|1|PING|-|extra",
  ])("分类为 BAD_FRAME：%s", (body) => {
    expect(decode(raw(body))).toMatchObject([{ kind: "error", code: "BAD_FRAME" }]);
  });
});

describe("有界增量解码", () => {
  it("任意单处分片和逐字节分片均保留完整帧", () => {
    const bytes = encodeFrame(ping, 4096);
    for (let split = 0; split <= bytes.length; split += 1) {
      const decoder = new FrameDecoder(4096);
      expect([...decoder.push(bytes.subarray(0, split)), ...decoder.push(bytes.subarray(split))])
        .toEqual([frameResult(ping)]);
    }
    const decoder = new FrameDecoder(4096);
    const results = [...bytes].flatMap((byte) => [...decoder.push(Uint8Array.of(byte))]);
    expect(results).toEqual([frameResult(ping)]);
  });

  it("粘连帧按输入顺序输出，CRLF 可跨分片", () => {
    const reply: WireFrame = { kind: FrameKind.A, id: 1, code: "REGISTERED", data: "-" };
    const bytes = raw("AT1|Q|1|PING|-", "\r\n");
    const decoder = new FrameDecoder(4096);
    expect([...decoder.push(bytes.subarray(0, -1))]).toEqual([]);
    expect([...decoder.push(Buffer.concat([bytes.subarray(-1), encodeFrame(reply, 4096)]))])
      .toEqual([frameResult(ping), frameResult(reply)]);
  });

  it("长度上限包含 LF 或 CRLF，等于上限时接收", () => {
    const bytes = encodeFrame(ping, 4096);
    expect(decode(bytes, bytes.length)).toEqual([frameResult(ping)]);
    expect(() => encodeFrame(ping, bytes.length - 1)).toThrow(RangeError);
    expect(decode(bytes, bytes.length - 1)).toEqual([
      { kind: "error", code: "FRAME_TOO_LONG", received_id: null },
    ]);
    const crlf = raw("AT1|Q|1|PING|-", "\r\n");
    expect(decode(crlf, crlf.length)).toEqual([frameResult(ping)]);
    expect(decode(crlf, crlf.length - 1)).toMatchObject([{ kind: "error", code: "FRAME_TOO_LONG" }]);
  });

  it("超长仅报告一次，丢弃至 LF 后恢复，不重解析尾片段", () => {
    const decoder = new FrameDecoder(64);
    expect([...decoder.push(Buffer.alloc(64, 65))]).toEqual([
      { kind: "error", code: "FRAME_TOO_LONG", received_id: null },
    ]);
    expect([...decoder.push(Buffer.alloc(1_000_000, 65))]).toEqual([]);
    expect([...decoder.push(encodeFrame(ping, 64))]).toEqual([]);
    expect([...decoder.push(encodeFrame(ping, 64))]).toEqual([frameResult(ping)]);
  });

  it("损坏 CRC 不可信任编号，下一完整帧仍能解析", () => {
    const bad = Buffer.from(encodeFrame(ping, 4096));
    bad[6] = 50;
    expect(decode(Buffer.concat([bad, encodeFrame(ping, 4096)]))).toEqual([
      { kind: "error", code: "BAD_CRC", received_id: null }, frameResult(ping),
    ]);
  });

  it.each([
    Buffer.from("AT1|Q|1|PING|-*abcd\n"),
    Buffer.from("AT1|Q|1|PING|-\n"),
    raw("AT1|Q|1|PING|-", "\r\r\n"),
    raw("AT1|Q|1|PING|\u0000"),
    raw("AT1|Q|1|PING|é"),
    Buffer.from("\n"),
  ])("拒绝 CRC 结构错误、控制字符和非 ASCII，随后恢复", (bad) => {
    expect(decode(Buffer.concat([bad, encodeFrame(ping, 4096)]))).toMatchObject([
      { kind: "error", code: "BAD_FRAME" }, frameResult(ping),
    ]);
  });

  it("保留未完成尾帧，空输入不触发结果", () => {
    const decoder = new FrameDecoder(4096);
    const bytes = encodeFrame(ping, 4096);
    expect([...decoder.push(bytes.subarray(0, -1))]).toEqual([]);
    expect([...decoder.push(new Uint8Array())]).toEqual([]);
    expect([...decoder.push(bytes.subarray(-1))]).toEqual([frameResult(ping)]);
  });

  it.each([0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1])("拒绝无效帧长：%s", (limit) => {
    expect(() => new FrameDecoder(limit)).toThrow(RangeError);
    expect(() => encodeFrame(ping, limit)).toThrow(RangeError);
  });
});
