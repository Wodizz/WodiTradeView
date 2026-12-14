"""Exercise real ib_async against an in-process TWS market-data fixture."""
import asyncio
import json
from pathlib import Path
import struct
import sys
import time

from ib_async._pb.ContractDataRequest_pb2 import ContractDataRequest
from ib_async._pb.ContractDataEnd_pb2 import ContractDataEnd
from ib_async._pb.ContractData_pb2 import ContractData
from ib_async._pb.Contract_pb2 import Contract
from ib_async._pb.ContractDetails_pb2 import ContractDetails
from ib_async._pb.ManagedAccounts_pb2 import ManagedAccounts
from ib_async._pb.NextValidId_pb2 import NextValidId
from ib_async._pb.SecDefOptParamsRequest_pb2 import SecDefOptParamsRequest
from ib_async._pb.SecDefOptParameter_pb2 import SecDefOptParameter
from ib_async._pb.SecDefOptParameterEnd_pb2 import SecDefOptParameterEnd
from ib_async._pb.MarketDataRequest_pb2 import MarketDataRequest
from ib_async._pb.MarketDataType_pb2 import MarketDataType
from ib_async._pb.TickSize_pb2 import TickSize
from ib_async._pb.TickOptionComputation_pb2 import TickOptionComputation
from ib_async._pb.TickString_pb2 import TickString
from ib_async._pb.TickPrice_pb2 import TickPrice


def packet(payload):
    return struct.pack(">I", len(payload)) + payload


def msg(code, value):
    return packet(struct.pack(">I", code + 200) + value.SerializeToString())


async def mock_tws(reader, writer):
    async def read():
        size, = struct.unpack(">I", await reader.readexactly(4))
        return await reader.readexactly(size)

    async def request(code, kind):
        raw = await read()
        assert raw[:4] == struct.pack(">I", code+200), raw[:6]
        return kind.FromString(raw[4:])

    assert await reader.readexactly(4) == b"API\0"
    await read()
    writer.write(packet(b"226\00020261123 09:31:00 EST\0"))
    assert (await read())[:4] == struct.pack(">I", 271)
    writer.write(msg(9, NextValidId(orderId=1)))
    writer.write(msg(15, ManagedAccounts(accountsList="PRIVATE_TEST_ACCOUNT")))
    assert (await read())[:4] == struct.pack(">I", 259)
    query = await request(9, ContractDataRequest)
    assert query.contract.secType == "IND"
    underlying = Contract(conId=8, symbol="SPX", currency="USD", secType="IND", exchange="CBOE")
    writer.write(msg(10, ContractData(reqId=query.reqId, contract=underlying, contractDetails=ContractDetails())))
    writer.write(msg(52, ContractDataEnd(reqId=query.reqId)))
    chain = await request(78, SecDefOptParamsRequest)
    assert chain.underlyingConId == 8
    for root in ("SPX", "SPXW"):
        writer.write(msg(75, SecDefOptParameter(reqId=chain.reqId, exchange="SMART",
            underlyingConId=8, tradingClass=root, multiplier="100", expirations=["20991218"], strikes=[6400., 6410.])))
    writer.write(msg(76, SecDefOptParameterEnd(reqId=chain.reqId)))
    query = await request(9, ContractDataRequest)
    assert query.contract.tradingClass == "SPXW"
    assert query.contract.lastTradeDateOrContractMonth == "20991218"
    for con_id, side, root in [(101,"C","SPXW"),(102,"P","SPXW"),(103,"C","SPX")]:
        contract = Contract(conId=con_id, symbol="SPX", currency="USD", secType="OPT", exchange="SMART",
                            tradingClass=root, lastTradeDateOrContractMonth="20991218", multiplier=100,
                            strike=6400, right=side)
        writer.write(msg(10, ContractData(reqId=query.reqId, contract=contract, contractDetails=ContractDetails(underConId=8))))
    writer.write(msg(52, ContractDataEnd(reqId=query.reqId)))
    for _ in range(2):
        req = await request(1, MarketDataRequest)
        assert req.contract.conId in (101, 102)
        assert req.genericTickList == "101,375" and not req.regulatorySnapshot and not req.snapshot
        rid, call = req.reqId, req.contract.right == "C"
        writer.write(msg(58, MarketDataType(reqId=rid, marketDataType=1 if call else 3)))
        writer.write(msg(2, TickSize(reqId=rid, tickType=27 if call else 28, size="700")))
        writer.write(msg(2, TickSize(reqId=rid, tickType=8, size="123")))
        for field, price in [(1,2.5),(2,2.7),(4,2.6)]:
            writer.write(msg(1, TickPrice(reqId=rid, tickType=field, price=price, size="7")))
        writer.write(msg(46, TickString(reqId=rid, tickType=45, value=str(int(time.time())))))
        writer.write(msg(46, TickString(reqId=rid, tickType=77, value=f"2.6;17;{int(time.time()*1000)};123;2.5;true")))
        writer.write(msg(21, TickOptionComputation(reqId=rid,tickType=13,tickAttrib=0,
                         impliedVol=.165,delta=.55,gamma=.02,undPrice=6400,optPrice=2.6)))
    await writer.drain()
    await asyncio.sleep(.6)
    writer.close()


async def verify():
    server = await asyncio.start_server(mock_tws, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    path = Path(__file__).resolve().parents[1] / "src" / "ibkr.py"
    async with server:
        proc = await asyncio.create_subprocess_exec(
            sys.executable,"-I","-B","-u",str(path),"SPX",str(port),"738","options",
            stdin=asyncio.subprocess.PIPE,stdout=asyncio.subprocess.PIPE)
        try:
            data = dict(id=12,method="ibkr.window",expiry="",spot=6401,scope=1,watch=1)
            stdout, _ = await asyncio.wait_for(proc.communicate(json.dumps(data).encode()+b"\n"), 10)
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
    assert b"PRIVATE_TEST_ACCOUNT" not in stdout
    packets = [json.loads(line) for line in stdout.splitlines()]
    reply = next(r for r in packets if r.get("id")==12)
    assert reply["result"]["rows"] == [["SPXW991218C6400000.US",6400,"C"],["SPXW991218P6400000.US",6400,"P"]], reply
    values = {r["symbol"]:r for m in packets if m.get("kind")=="options" for r in m["rows"]}
    live = values["SPXW991218C6400000.US"]
    assert live["book"]==[2.5,7,2.7,7] and live["last"]==2.6, live
    assert live["trades"][0][1:]==[2.6,17] and live["oi"]==700 and live["vol"]==123,live
    assert live["iv"]==.165 and live["delta"]==.55 and live["gamma"]==.02
    assert list(values["SPXW991218P6400000.US"]) == ["symbol"]
    print("PASS TWS option-only socket, SPXW selection, validated strikes, bid/ask, OI, volume, last, RT trades, model Greeks, delayed-data rejection.")


if __name__ == "__main__":
    asyncio.run(verify())
