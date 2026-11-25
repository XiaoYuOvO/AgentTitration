from devices.board import Exchange


def buses(uarts, elapsed):
    return {name: Exchange(uart, elapsed) for name, uart in uarts.items()}


def at1(config, mode, links, valve, elapsed):
    from at1 import inspection, movement, prepare
    from at1.device import Device
    from at1.stopping import COMMANDS
    from at1.session import Session
    from devices.configuration import Profile
    from devices.operations import Controller

    profile = Profile(config, mode)
    boards = {
        name: Controller(name, link, profile.boards[name]["address"], 4 if name == "B1" else 5)
        for name, link in links.items()
    }
    if mode == "simulation":
        channels = tuple(i for a in profile.axes.values() if a.board == "B2" for i in a.channels)
        boards["B2"].stop_channels = channels or (0,)
    device = Device(profile, boards, valve, elapsed)
    return Session(
        device, (inspection.COMMANDS, prepare.COMMANDS, movement.COMMANDS, COMMANDS), elapsed
    )


def simulate(config, elapsed):
    from devices.simulator import MemoryUart, MemoryValve

    return at1(
        config,
        "simulation",
        buses({"B1": MemoryUart(4), "B2": MemoryUart(5)}, elapsed),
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
