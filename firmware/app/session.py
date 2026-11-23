class DiagnosticSession:
    def __init__(self, frame_limit, heartbeat_ms):
        self.frame_limit = frame_limit
        self.heartbeat_ms = heartbeat_ms
        self.synced = False
        self.version = 1
        self.last_id = 0
        self.last_request = None
        self.last_reply = None
        self.last_live = 0

    def _error(self, reason, received):
        expected = min(self.last_id + 1, 2147483647)
        data = "%s,%s,%d,%d" % (reason, "?" if received is None else received, expected, self.version)
        return (("E", 0, "ERROR", data),)

    def lose_sync(self, reason, received=None):
        self.synced = False
        self.version = min(2147483647, self.version + 1)
        return self._error(reason, received)

    def tick(self, now, elapsed):
        if self.synced and elapsed(now, self.last_live) >= self.heartbeat_ms:
            return self.lose_sync("HEARTBEAT_TIMEOUT")
        return ()

    def handle(self, frame, now):
        kind, number, code, data = frame
        if kind != "Q":
            return self.lose_sync("BAD_FRAME", number)
        if code == "SYNC":
            if len(data) != 32 or any(c not in "0123456789abcdef" for c in data):
                return self.lose_sync("BAD_ARGUMENT", 0)
            self.synced = True
            self.version = min(2147483647, self.version + 1)
            self.last_live = now
            snapshot = ("NONE,N,SW,%s,at-bench.1,1,%d,SYNCED,UNARMED,%d,0,NONE,0,0,0,NONE,%d,2,%d,60000"
                        % (data, self.last_id, self.version, self.frame_limit, self.heartbeat_ms))
            return (("R", 0, "OK", snapshot),)
        if not self.synced:
            return self._error("NEED_SYNC", number)
        if number == self.last_id:
            if frame == self.last_request:
                return self.last_reply
            return self.lose_sync("ID_CONFLICT", number)
        if number < self.last_id:
            return self._error("STALE_ID", number)
        if number != self.last_id + 1:
            return self.lose_sync("SEQUENCE_GAP", number)
        self.last_id = number
        self.last_request = frame
        ack = ("A", number, "REGISTERED", "-")
        if code == "PING" and data == "-":
            self.last_live = now
            result = ("R", number, "OK", "NONE,N,SW,%d,%d" % (self.version, self.heartbeat_ms))
        else:
            reason = "BAD_ARGUMENT" if code == "PING" else "UNSUPPORTED"
            result = ("R", number, "REJECTED", reason + ",N,SW")
        self.last_reply = (ack, result)
        return self.last_reply
