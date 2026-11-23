import { DeviceTicketStatus } from "../../ports/device.js";
import { randomUUID } from "node:crypto";
import type { DeviceDescriptor, DeviceTerminal, DeviceTicket, Registered, TransportUncertainty } from "../../ports/device.js";

export class DeviceTicketState {
  readonly descriptor: DeviceDescriptor;
  readonly ticket: DeviceTicket;
  selected = false;
  write_started = false;
  registered = false;
  finished = false;
  id: number | null = null;
  generation: string | null = null;
  ackTimer: ReturnType<typeof setTimeout> | undefined;
  terminalTimer: ReturnType<typeof setTimeout> | undefined;
  private resolveRegistered: ((value: Registered | TransportUncertainty) => void) | undefined;
  private resolveTerminal: ((value: DeviceTerminal) => void) | undefined;

  constructor(descriptor: DeviceDescriptor, readonly heartbeatTrace?: (frame: string) => void) {
    this.descriptor = structuredClone(descriptor);
    this.ticket = {
      ticket_id: randomUUID(), operation_id: this.descriptor.operation_id,
      registered: new Promise((resolve) => { this.resolveRegistered = resolve; }),
      terminal: new Promise((resolve) => { this.resolveTerminal = resolve; }),
    };
  }

  acknowledge(): void {
    if (this.finished || this.id === null || this.generation === null) return;
    this.registered = true;
    clearTimeout(this.ackTimer);
    this.resolveRegistered?.({
      status: DeviceTicketStatus.Registered, operation_id: this.descriptor.operation_id,
      pico_request_id: this.id, communication_generation: this.generation,
    });
    this.resolveRegistered = undefined;
  }

  finish(value: DeviceTerminal): void {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.ackTimer);
    clearTimeout(this.terminalTimer);
    this.resolveTerminal?.(value);
    this.resolveTerminal = undefined;
  }

  fail(code: string): void {
    const value: TransportUncertainty = {
      status: this.write_started ? DeviceTicketStatus.PossiblySubmitted : DeviceTicketStatus.NotSubmitted,
      operation_id: this.descriptor.operation_id, pico_request_id: this.id,
      communication_generation: this.generation, code,
    };
    this.resolveRegistered?.(value);
    this.resolveRegistered = undefined;
    this.finish(value);
  }
}
