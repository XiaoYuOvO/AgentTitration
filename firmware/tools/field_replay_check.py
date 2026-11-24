def replay_checks():
    elapsed = lambda now, then: now - then
    profile = read_only_profile("ram-test", "at-replay.1")
    for b in profile["boards"].values():
        b.update({"sample": "fixture", "dialect": "echo-csv-crlf-v1", "stop_all_test": "fixture"})
    profile["axes"]["WATER"] = {"board": "B2", "channels": [1], "directions": [1], "min": -100, "max": 100,
        "delta": 100, "speed": 60, "trigger": 0, "wiring": "fixture", "direction": "fixture", "limit_test": "fixture",
        "stop_test": "fixture", "counter_test": "fixture", "calibration": "fixture", "abort_test": "fixture"}
    profile["safe_z"] = 0
    for name, channels, travel in (("X", [0, 1], 50), ("Y", [2], 50), ("Z", [3], -50)):
        axis = dict(profile["axes"]["WATER"])
        axis.update({"board": "B1", "channels": channels, "directions": [1]*len(channels), "home": travel})
        profile["axes"][name] = axis
    checked_profile(profile, "ram-test", True)

    class HomeReplay(ReplayUart):
        mask_second_x = False

        def write(self, data):
            if self.mask_second_x and data.startswith(b"#SwitchStatus,"):
                self.switches[3] = 1
            return super().write(data)

    b1 = HomeReplay()
    buses = {"B1": FourAxisBus(b1, 1, elapsed), "B2": FourAxisBus(ReplayUart(), 1, elapsed)}
    session = FieldSession(elapsed, buses, profile)
    clock = [0]

    def tick():
        clock[0] += 1
        return session.tick(clock[0])

    def send(op, data):
        return session.handle(("Q", session.last_id + 1, op, data), clock[0])

    def sync():
        return session.handle(("Q", 0, "SYNC", "a"*32), clock[0])[0][3]

    def terminal(op, data, expected="OK"):
        events = send(op, data)
        for _ in range(1600):
            if events and events[-1][0] == "R":
                if events[-1][2] != expected:
                    raise ValueError(events[-1])
                return events[-1][3]
            events = tick()
        raise ValueError("missing result")

    sync()
    terminal("ENABLE", "B2")
    terminal("REF", "WATER,0,1")
    terminal("ARM", "%d,1" % session.version)
    first = send("PMOVE", "WATER,40,60,2,0,1000")[0][1]
    for _ in range(150):
        tick()
        if session.transaction.cycles["B2"].phase == "moving":
            break
    mid = terminal("ABORT", str(first))
    assert session.terminal.reply[2] == "ABORTED" and session.raw_counts["WATER"] == (20,)
    buses["B2"].uart.drop = "RUN"
    second = send("PMOVE", "WATER,40,60,3,0,1000")[0][1]
    session.disconnect()
    for _ in range(1400):
        tick()
    reopened = sync()
    lost = terminal("RESULT", str(second))
    assert "TERMINAL,FAILED;BOARD_TIMEOUT" in lost and session.raw_counts["WATER"] == (40,)
    duplicates = session.handle(("Q", second, "PMOVE", "WATER,40,60,3,0,1000"), clock[0])
    assert duplicates[-1] == session.terminal.reply
    results = {"identity": session.identity, "abort": mid, "resync": reopened, "lost_ack": lost,
               "replayed_id": second, "final_counter": session.raw_counts["WATER"][0], "mode": session.mode}

    session = FieldSession(elapsed, buses, profile)
    sync()
    terminal("ENABLE", "B1")
    terminal("ENABLE", "B2")
    terminal("ARM", "%d,1" % session.version)
    b1.counts[:] = [44617, 44616, 87146, -634292]
    z = terminal("HOME", "Z,30,600")
    xy = terminal("HOME", "XY,30,600")
    assert session.raw_counts["X"] == (0, 0)
    for name in ("X", "Y", "Z"):
        assert session.axes[name].reference == "HOME" and session.axes[name].position == 0
    b1.mask_second_x = True
    missing = terminal("HOME", "XY,30,600", "UNKNOWN")
    assert missing.startswith("EXECUTION_TIMEOUT,U,UNKNOWN,") and session.mode == "FAULT"
    assert all(session.axes[n].reference == "UNKNOWN" for n in ("X", "Y"))
    assert all(b.uart.states == [0]*4 for b in buses.values())
    results["home"] = {"z": z, "xy": xy, "missing_x_trigger": missing, "mode": session.mode}
    profile["axes"] = {"SYRINGE": dict(profile["axes"]["WATER"])}
    profile["axes"]["SYRINGE"].update(channels=[0], abort_test=None)
    profile["valve"] = {"outputs": [499, 1501], "settle_ms": 1, "evidence": "fixture"}
    checked_profile(profile, "ram-test", True)
    bus = SyringeReplayBus(1, elapsed)
    bus.uart.counts[1:] = [2222846, 2, 3, 4]
    session = FieldSession(elapsed, {"B1": buses["B1"], "B2": bus}, profile, lambda pulse: clock[0])
    sync()
    terminal("ENABLE", "B2")
    terminal("REF", "SYRINGE,0,1")
    terminal("ARM", "%d,1" % session.version)
    terminal("VALVE", "499,1,1")
    args = "SYRINGE,40,60,2,2,1000"
    active = send("PMOVE", args)[0][1]
    while session.transaction.cycles["B2"].phase != "moving":
        tick()
        assert session.transaction and clock[0] - session.transaction.started < 1000
    stop = terminal("HALT", "%d,0" % active)
    assert bus.uart.counts == [20, 2222846, 2, 3, 4] and bus.uart.states == [0]*5
    before = bus.uart.writes
    session.disconnect()
    sync()
    result = terminal("RESULT", str(active))
    duplicate = session.handle(("Q", active, "PMOVE", args), clock[0])
    assert duplicate[-1] == session.terminal.reply and bus.uart.writes == before
    results["syringe_halt"] = {"halt": stop, "result": result, "counts": bus.uart.counts, "mode": session.mode}
    return results
