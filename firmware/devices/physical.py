class Valve:
    def __init__(self, machine):
        self.machine = machine
        self.pwm = None

    def write(self, pulse):
        if self.pwm is None:
            self.pwm = self.machine.PWM(self.machine.Pin(2), freq=50)
        self.pwm.duty_u16(pulse * 65535 // 20000)

    def close(self):
        if self.pwm:
            self.pwm.deinit()


def open_uarts(machine, boards):
    uarts = {}
    try:
        for name, number, tx, rx in (("B1", 0, 0, 1), ("B2", 1, 4, 5)):
            uarts[name] = machine.UART(
                number,
                baudrate=boards[name]["baud"],
                bits=8,
                parity=None,
                stop=1,
                tx=machine.Pin(tx),
                rx=machine.Pin(rx),
                timeout=0,
                timeout_char=1,
                rxbuf=512,
                txbuf=256,
            )
        return uarts
    except Exception:
        for uart in uarts.values():
            uart.deinit()
        raise
