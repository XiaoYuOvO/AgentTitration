import { openVirtualSerialTransport, verifyVirtualSerialPair } from "../../../dist/shared-service/src/infrastructure/device/virtual-serial-transport.js";
import { createSimulatedByteTransport } from "../../../dist/shared-service/src/infrastructure/simulation/simulated-byte-transport.js";
import { ByteWriteOutcome } from "../../../dist/shared-service/src/ports/device.js";

const [, endpoint] = await verifyVirtualSerialPair(process.argv.slice(2));
const serial = await openVirtualSerialTransport(endpoint);
const pico = createSimulatedByteTransport();
let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  await Promise.all([serial.close(), pico.close()]);
  if (process.connected) process.disconnect();
}
function relay(target, bytes) {
  if (stopping) return;
  void target.write(bytes).then(result => {
    if (result.outcome !== ByteWriteOutcome.Written) return stop(1);
  });
}
serial.onBytes(bytes => relay(pico, bytes));
pico.onBytes(bytes => relay(serial, bytes));
serial.onClose(() => { void stop(1); });
pico.onClose(() => { void stop(1); });
process.on("disconnect", () => { void stop(0); });
process.once("message", command => { if (command === "stop") void stop(0); });
process.send("ready");
