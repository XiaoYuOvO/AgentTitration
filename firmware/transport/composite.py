import struct


def descriptors(stock):
    ctrl, notify, label = stock.itf_max, stock.ep_max, stock.str_max
    data, bulk = ctrl + 1, notify + 1
    functions = (
        (8, 11, ctrl, 2, 2, 2, 0, label),
        (9, 4, ctrl, 0, 1, 2, 2, 0, label),
        (5, 36, 0, 32, 1),
        (5, 36, 1, 0, data),
        (4, 36, 2, 2),
        (5, 36, 6, ctrl, data),
        (7, 5, 128 + notify, 3, 8, 0, 16),
        (9, 4, data, 0, 2, 10, 0, 0, 0),
        (7, 5, bulk, 2, 64, 0, 0),
        (7, 5, 128 + bulk, 2, 64, 0, 0),
    )
    config = bytearray(stock.desc_cfg)
    for entry in functions:
        config.extend(bytes(entry))
    config[4] += 2
    struct.pack_into("<H", config, 2, len(config))
    return config


class DataPort:
    def __init__(self, usb):
        self.usb = usb
        stock = usb.BUILTIN_DEFAULT
        self.interface = stock.itf_max
        self.rx_ep = stock.ep_max + 1
        self.tx_ep = self.rx_ep + 128
        self.coding = bytearray((0, 194, 1, 0, 0, 0, 8))
        self.packet = bytearray(64)
        self.generation = 0
        self.reset()
        usb.active(False)
        usb.builtin_driver = stock
        usb.config(
            stock.desc_dev,
            descriptors(stock),
            {stock.str_max: "AgentTitration Data"},
            reset_cb=self.reset,
            open_itf_cb=self.opened,
            control_xfer_cb=self.control,
            xfer_cb=self.transferred,
        )
        usb.active(True)

    def reset(self):
        self.ready = self.dtr = False
        self.reading = self.writing = False
        self.received = self.sent = 0
        self.generation += 1

    def opened(self, _descriptor):
        self.ready = True

    def control(self, phase, setup):
        if setup[4] != self.interface or setup[5]:
            return False
        request = setup[1]
        if request in (32, 33):
            if phase == 1:
                return self.coding
            if phase == 3 and request == 32:
                self.generation += 1
            return True
        if request == 34 and phase == 3:
            dtr = bool(setup[2] & 1)
            if dtr != self.dtr:
                self.generation += 1
                self.dtr = dtr
        return request in (34, 35)

    def transferred(self, ep, result, count):
        if ep == self.rx_ep:
            self.reading = False
            if not result and self.dtr:
                self.received = count
                self.received_generation = self.generation
        elif ep == self.tx_ep:
            self.writing = False
            if not result and self.write_generation == self.generation:
                self.sent = count
        return True

    def read(self):
        if self.received:
            epoch = self.received_generation
            block = bytes(memoryview(self.packet)[: self.received])
            self.received = 0
            return epoch, block
        if self.ready and self.dtr and not self.reading:
            self.reading = self.usb.submit_xfer(self.rx_ep, self.packet)
        return b""

    def write(self, block):
        if self.sent:
            count, self.sent = self.sent, 0
            return count
        if self.ready and self.dtr and not self.writing:
            self.write_generation = self.generation
            self.writing = self.usb.submit_xfer(self.tx_ep, memoryview(block)[:63])
        return 0


port = None


def configure(usb):
    global port
    port = DataPort(usb)
