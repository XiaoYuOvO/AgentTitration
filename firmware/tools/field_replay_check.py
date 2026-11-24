def replay_checks():
    elapsed = lambda now, then: now - then
    profile = read_only_profile("ram-test", "at-replay.1")
    for b in profile["boards"].values():
        b.update({"sample": "fixture", "dialect": "echo-csv-crlf-v1", "stop_all_test": "fixture"})
    profile["axes"]["WATER"] = {"board": "B2", "channels": [1], "directions": [1], "min": -100, "max": 100,
        "delta": 100, "speed": 60, "trigger": 0, "wiring": "fixture", "direction": "fixture", "limit_test": "fixture",
        "stop_test": "fixture", "counter_test": "fixture", "calibration": "fixture", "abort_test": "fixture"}
    checked_profile(profile, "ram-test", True)
    buses = {b: FourAxisBus(ReplayUart(), 1, elapsed) for b in profile["boards"]}
    session = FieldSession(elapsed, buses, profile)
    clock = [0]

    def tick():
        clock[0] += 1
        return session.tick(clock[0])

    def send(op, data):
        return session.handle(("Q", session.last_id + 1, op, data), clock[0])

    def sync():
        return session.handle(("Q", 0, "SYNC", "a"*32), clock[0])[0][3]

    def ok(op, data):
        events = send(op, data)
        for _ in range(1600):
            if events and events[-1][0] == "R":
                if events[-1][2] != "OK":
                    raise ValueError(events[-1])
                return events[-1][3]
            events = tick()
        raise ValueError("missing result")

    sync()
    ok("ENABLE", "B2")
    ok("REF", "WATER,0,1")
    ok("ARM", "%d,1" % session.version)
    first = send("PMOVE", "WATER,40,60,2,0,1000")[0][1]
    for _ in range(150):
        tick()
        if session.transaction.cycles["B2"].phase == "moving":
            break
    mid = ok("ABORT", str(first))
    assert session.terminal.reply[2] == "ABORTED" and session.raw_counts["WATER"] == (20,)
    buses["B2"].uart.drop = "RUN"
    second = send("PMOVE", "WATER,40,60,3,0,1000")[0][1]
    session.disconnect()
    for _ in range(1400):
        tick()
    reopened = sync()
    lost = ok("RESULT", str(second))
    assert "TERMINAL,FAILED;BOARD_TIMEOUT" in lost and session.raw_counts["WATER"] == (40,)
    duplicates = session.handle(("Q", second, "PMOVE", "WATER,40,60,3,0,1000"), clock[0])
    assert duplicates[-1] == session.terminal.reply
    return {"identity": session.identity, "abort": mid, "resync": reopened, "lost_ack": lost,
            "replayed_id": second, "final_counter": session.raw_counts["WATER"][0], "mode": session.mode}
