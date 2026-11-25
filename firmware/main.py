def main():
    import time
    from devices.configuration import Profile, read_json, read_mode
    from runtime import at1, buses, serve, simulate
    from transport import composite

    mode = read_mode()
    config = read_json("hardware")
    if mode == "simulation":
        serve(composite.port, simulate(config, time.ticks_diff), time)
        return
    import machine
    from devices.physical import open_uarts, Valve

    profile = Profile(config, "field")
    uarts = open_uarts(machine, config["boards"])
    valve = Valve(machine)
    try:
        links = buses(uarts, time.ticks_diff)
        if mode == "passthrough":
            from transport.bridge import BoardBridge

            app = BoardBridge(links)
        else:
            app = at1(profile, links, valve, time.ticks_diff)
        serve(composite.port, app, time)
    finally:
        valve.close()
        for uart in uarts.values():
            uart.deinit()


if __name__ == "__main__":
    main()
