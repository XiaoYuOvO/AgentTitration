import { SerialPort } from "serialport";

export function traceSerial(fault, selectMotion = () => true) {
  const emit = SerialPort.prototype.emit, write = SerialPort.prototype.write;
  const rows = [], ports = new Map();
  let target = null, injected = false;
  SerialPort.prototype.write = function (chunk, ...args) {
    const frame = Buffer.from(chunk).toString("ascii").trimEnd();
    rows.push({ t: Date.now(), port: ports.get(this)?.id, tx: frame });
    const match = /^AT1\|Q\|(\d+)\|PMOVE\|/.exec(frame);
    if (match && !target && selectMotion(frame)) target = match[1];
    return write.call(this, chunk, ...args);
  };
  SerialPort.prototype.emit = function (event, ...args) {
    if (event === "open") {
      ports.set(this, { id: ports.size + 1, buffer: "" });
      rows.push({ t: Date.now(), opened: ports.size });
    }
    const port = ports.get(this);
    if (event === "close") rows.push({ t: Date.now(), closed: port?.id });
    if (event !== "data" || !port) return emit.call(this, event, ...args);
    port.buffer += args[0].toString("ascii");
    let end;
    while ((end = port.buffer.indexOf("\n")) !== -1) {
      const raw = port.buffer.slice(0, end + 1);
      port.buffer = port.buffer.slice(end + 1);
      const [, kind, id] = raw.split("|");
      const suppress = !injected && id === target && ((kind === "A" && fault === "drop-ack") || (kind === "R" && fault === "drop-result"));
      rows.push({ t: Date.now(), port: port.id, rx: raw.trimEnd(), ...(suppress ? { suppressed: true } : {}) });
      if (suppress) { injected = true; continue; }
      emit.call(this, "data", Buffer.from(raw, "ascii"));
      if (!injected && id === target && kind === "A" && fault === "reopen") {
        injected = true;
        this.close();
      }
    }
    return true;
  };
  return {
    rows,
    get target() { return target; },
    recovered() {
      if (!injected || !target) return false;
      const query = rows.find(r => r.port > 1 && r.tx?.includes("|RESULT|" + target + "*"));
      if (!query) return false;
      const id = query.tx.split("|")[2];
      return rows.some(r => r.port === query.port && r.rx?.startsWith("AT1|R|" + id + "|OK|") && r.rx.includes(",PMOVE,TERMINAL,"))
        && rows.some(r => r.port === query.port && r.tx?.includes("|PING|") &&
          rows.some(s => s.port === query.port && s.rx?.startsWith("AT1|R|" + r.tx.split("|")[2] + "|OK|")));
    },
    restore() { SerialPort.prototype.emit = emit; SerialPort.prototype.write = write; },
  };
}
