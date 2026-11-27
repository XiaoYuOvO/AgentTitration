from devices.board import Exchange


def buses(uarts, elapsed):
    return {name: Exchange(uart, elapsed) for name, uart in uarts.items()}


def at1(profile, links, valve, elapsed):
    from at1 import inspection, movement, prepare
    from at1.device import Device
    from at1.stopping import COMMANDS
    from at1.session import Session
    from devices.operations import Controller

    boards = {
        name: Controller(name, link, profile.boards[name]["address"], 4 if name == "B1" else 5)
        for name, link in links.items()
    }
    if profile.mode == "simulation":
        channels = tuple(i for a in profile.axes.values() if a.board == "B2" for i in a.channels)
        boards["B2"].stop_channels = channels or (0,)
    device = Device(profile, boards, valve, elapsed)
    return Session(
        device, (inspection.COMMANDS, prepare.COMMANDS, movement.COMMANDS, COMMANDS), elapsed
    )


def simulate(config, elapsed):
    from devices.configuration import Profile
    from devices.simulator import MemoryUart, MemoryValve

    profile = Profile(config, "simulation")
    switches = {i: (axis.home_direction, axis.upper if axis.home_direction > 0 else axis.lower)
                for axis in profile.axes.values() if axis.board == "B1" and axis.home_direction for i in axis.channels}
    return at1(
        profile,
        buses({"B1": MemoryUart(4, switches), "B2": MemoryUart(5)}, elapsed),
        MemoryValve(),
        elapsed,
    )


def serve(port, app, clock):
    from transport.lines import Server

    server = Server(port, app)
    try:
        while True:
            server.step(clock.ticks_ms())
            clock.sleep_ms(1)
    finally:
        if hasattr(app, "shutdown"):
            app.shutdown(clock)
