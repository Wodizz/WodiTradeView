"""Exercise the actual adapter, serialization and live corrections without TWS."""
import asyncio
import json
import struct
import sys
from pathlib import Path

from ib_async._pb.HistoricalData_pb2 import HistoricalData
from ib_async._pb.HistoricalDataBar_pb2 import HistoricalDataBar
from ib_async._pb.HistoricalDataEnd_pb2 import HistoricalDataEnd
from ib_async._pb.HistoricalDataRequest_pb2 import HistoricalDataRequest
from ib_async._pb.HistoricalDataUpdate_pb2 import HistoricalDataUpdate
from ib_async._pb.ManagedAccounts_pb2 import ManagedAccounts
from ib_async._pb.MarketDataTypeRequest_pb2 import MarketDataTypeRequest
from ib_async._pb.NextValidId_pb2 import NextValidId


def packet(payload):
    return struct.pack(">I", len(payload)) + payload


def message(code, proto):
    return packet(struct.pack(">I", code + 200) + proto.SerializeToString())


async def serve(reader, writer):
    async def read():
        size, = struct.unpack(">I", await reader.readexactly(4))
        return await reader.readexactly(size)

    assert await reader.readexactly(4) == b"API\0"
    assert (await read()).startswith(b"v")
    writer.write(packet(b"226\00020261123 09:31:00 EST\0"))
    assert (await read())[:4] == struct.pack(">I", 271)
    writer.write(message(9, NextValidId(orderId=1000)))
    writer.write(message(15, ManagedAccounts(accountsList="PRIVATE_TEST_ACCOUNT")))
    m = await read()
    assert m[:4] == struct.pack(">I", 259)
    assert MarketDataTypeRequest.FromString(m[4:]).marketDataType == 1
    expected = {"SPX", "SPY", "TNX", "UUP", "VIX"}
    seen = set()
    for _ in range(7):
        m = await read()
        assert m[:4] == struct.pack(">I", 220), "Unexpected non-history request"
        req = HistoricalDataRequest.FromString(m[4:])
        symbol = req.contract.symbol
        day = req.barSizeSetting == "1 day"
        assert symbol in expected and req.keepUpToDate != day
        assert req.whatToShow == "TRADES" and req.formatDate == 2
        assert req.useRTH == (day or symbol in ("SPX", "TNX", "VIX"))
        seen.add((symbol, day))
        bar = HistoricalDataBar(date="20261123" if day else "1795444200",
                                open=100, high=102, low=98, close=101, volume="20", WAP="100")
        writer.write(message(17, HistoricalData(reqId=req.reqId, historicalDataBars=[bar])))
        writer.write(message(108, HistoricalDataEnd(reqId=req.reqId)))
        if symbol == "SPX" and not day:
            main = req.reqId
    assert seen == {(s, False) for s in expected} | {("SPX", True), ("SPY", True)}
    await asyncio.sleep(.1)
    for stamp in ["1795444200", "1795444260"]:
        bar = HistoricalDataBar(date=stamp, open=100, high=103, low=97,
                                close=102, volume="-1", WAP="100")
        writer.write(message(90, HistoricalDataUpdate(reqId=main, historicalDataBar=bar)))
    await writer.drain()
    await asyncio.sleep(.1)
    writer.close()


async def test():
    server = await asyncio.start_server(serve, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    path = Path(__file__).resolve().parents[1] / "src" / "ibkr.py"
    async with server:
        proc = await asyncio.create_subprocess_exec(
            sys.executable, "-I", "-B", "-u", str(path), "SPX", str(port), "738",
            stdout=asyncio.subprocess.PIPE)
        try:
            stdout, _ = await asyncio.wait_for(proc.communicate(), 8)
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
    assert b"PRIVATE_TEST_ACCOUNT" not in stdout
    data = [json.loads(line) for line in stdout.splitlines()]
    assert [x["kind"] for x in data] == ["connected"] + ["bars"]*7 + ["ready", "bars", "bars"], data
    assert all(m["rows"][0][0] == 1795444200000 for m in data[1:8])
    assert data[-2]["update"] and data[-2]["rows"] == [[1795444200000, 100, 103, 97, 102, None]]
    assert data[-1]["rows"][-1][0] == 1795444260000 and len(data[-1]["rows"]) == 2
    print("PASS IBKR loopback handshake, market data only, date conversion, correction, new minute and privacy.")


if __name__ == "__main__":
    asyncio.run(test())
