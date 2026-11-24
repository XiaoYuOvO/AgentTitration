OUT = 0x02
IN = 0x82


class UsbLink:
    def __init__(self, usb, decoder, session, encode):
        self.usb = usb
        self.decoder = decoder
        self.session = session
        self.encode = encode
        self.line = bytearray(b"\x00\xc2\x01\x00\x00\x00\x08")
        self.configured = self.dtr = self.maintenance = False
        self.epoch = self.applied = 0
        self.rx = bytearray(64)
        self.rx_busy = False
        self.received = self.frames = None
        self.tx_busy = False
        self.bus_reset = False
        self.pending = self.timeout_event = b""
        self.offset = 0

    def start(self):
        stock = self.usb.BUILTIN_DEFAULT
        self.usb.active(False)
        self.usb.builtin_driver = self.usb.BUILTIN_NONE
        self.usb.config(stock.desc_dev, stock.desc_cfg, {}, reset_cb=self.reset,
                        open_itf_cb=self.opened, control_xfer_cb=self.control,
                        xfer_cb=self.completed)
        self.usb.active(True)

    def restore_repl(self):
        self.usb.active(False)
        stock = self.usb.BUILTIN_DEFAULT
        self.usb.builtin_driver = stock
        self.usb.config(stock.desc_dev, stock.desc_cfg, {})
        self.usb.active(True)

    def reset(self):
        self.epoch += 1
        self.configured = self.dtr = self.rx_busy = False
        self.tx_busy = False
        self.bus_reset = True
        self.received = None

    def opened(self, descriptor):
        self.configured = True

    def control(self, stage, request):
        direction, code = request[0], request[1]
        if request[4] or request[5]:
            return False
        if (direction, code) in ((0x21, 0x20), (0xa1, 0x21)):
            if stage == 1:
                return self.line
            if stage == 3 and code == 0x20:
                self.epoch += 1
            return True
        if direction == 0x21 and code == 0x22:
            if stage == 3:
                dtr = bool(request[2] & 1)
                if self.dtr != dtr:
                    self.epoch += 1
                self.dtr = dtr
            return True
        if direction == 0x21 and code == 0x23:
            if stage == 3 and (request[2] or request[3]):
                self.maintenance = True
            return True
        return False

    def completed(self, ep, result, count):
        if ep == OUT:
            self.rx_busy = False
            if not result and count and self.dtr:
                self.received = (self.epoch, count)
        elif ep == IN:
            if not result and self.tx_busy:
                self.offset += count
            self.tx_busy = False
        return True

    def encoded(self, replies):
        return b"".join(self.encode(reply, self.session.frame_limit) for reply in replies)

    def step(self, now):
        if self.applied != self.epoch:
            self.applied = self.epoch
            self.frames = None
            self.decoder.reset()
            self.session.disconnect()
            self.timeout_event = b""
            if self.bus_reset:
                self.bus_reset = False
                self.pending = b""
                self.offset = 0
        event = self.session.tick(now)
        if not self.configured or not self.dtr:
            return
        if event:
            self.timeout_event += self.encoded(event)
        if self.tx_busy:
            return
        if self.offset == len(self.pending):
            self.pending, self.timeout_event = self.timeout_event, b""
            self.offset = 0
        if not self.pending:
            if self.received is not None:
                generation, count = self.received
                self.received = None
                if generation == self.applied:
                    self.frames = self.decoder.push(memoryview(self.rx)[:count])
            if self.frames is not None:
                try:
                    frame = next(self.frames)
                except StopIteration:
                    self.frames = None
                else:
                    if self.epoch != self.applied:
                        return
                    if isinstance(frame, ValueError):
                        replies = self.session.lose_sync(frame.reason, frame.received)
                    else:
                        replies = self.session.handle(frame, now)
                    self.pending = self.encoded(replies)
        if self.epoch != self.applied:
            return
        if self.pending:
            self.tx_busy = True
            if not self.submit(IN, self.pending[self.offset:self.offset + 63]):
                self.tx_busy = False
        elif self.frames is None and not self.rx_busy and self.received is None:
            self.rx_busy = True
            if not self.submit(OUT, self.rx):
                self.rx_busy = False

    def submit(self, ep, data):
        try:
            return self.usb.submit_xfer(ep, data)
        except OSError:
            if self.applied == self.epoch and self.configured:
                raise
            return False
