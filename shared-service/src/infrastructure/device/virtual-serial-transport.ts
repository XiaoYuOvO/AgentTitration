import { SerialPort } from "serialport";
import type { ByteTransport } from "../../ports/device.js";
import { openSerialByteTransport } from "./serial-byte-transport.js";
export { SerialCode as VirtualSerialCode } from "./serial-byte-transport.js";

const emulated = /^COM0COM\\PORT\\CNC([AB])([0-9]+)$/i;
const comName = /^COM[1-9][0-9]*$/;

type Endpoint = Readonly<{ path: string; pnpId: string }>;
export async function verifyVirtualSerialPair(names: readonly string[]): Promise<readonly [Endpoint, Endpoint]> {
  if (names.length !== 2 || names[0] === names[1] || names.some(name => !comName.test(name))) throw new Error("Two distinct COM names are required.");
  const ports = await SerialPort.list();
  const [first, second] = names.map(name => ports.find(port => port.path === name));
  const left = emulated.exec(first?.pnpId ?? ""), right = emulated.exec(second?.pnpId ?? "");
  if (!first?.pnpId || !second?.pnpId || !left || !right || left[1]!.toUpperCase() === right[1]!.toUpperCase() || left[2] !== right[2]) {
    throw new Error("COM names do not identify the two endpoints of one com0com pair.");
  }
  return [{ path: first.path, pnpId: first.pnpId }, { path: second.path, pnpId: second.pnpId }];
}

export async function openVirtualSerialTransport(endpoint: Endpoint): Promise<ByteTransport> {
  const matching = (await SerialPort.list()).find(port => port.path === endpoint.path && port.pnpId === endpoint.pnpId);
  if (!matching?.pnpId || !emulated.test(matching.pnpId)) throw new Error("Virtual serial endpoint identity changed.");
  return openSerialByteTransport(endpoint.path);
}
