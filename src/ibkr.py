"""Read-only IBKR chart and option feeds. stdout is a market-data-only pipe."""
import asyncio
import json
import logging
import math
import re
import sys
from pathlib import Path
from datetime import datetime, time
from zoneinfo import ZoneInfo

from ib_async import IB, Index, Stock
from ib_async.ib import StartupFetchNONE
sys.path.insert(0, str(Path(__file__).resolve().parent))
from ib_options import OptionFeed

NY = ZoneInfo("America/New_York")
INDICES = {"SPX", "VIX", "TNX"}


def emit(kind, **data):
    print(json.dumps(dict(host="ibkr", kind=kind, **data), allow_nan=False,
                     separators=(",", ":")), flush=True)


def candle(bar, daily):
    stamp = bar.date
    if daily:
        stamp = datetime.combine(stamp, time(9, 30), NY)
    if not isinstance(stamp, datetime) or stamp.tzinfo is None:
        return None
    prices = [float(x) for x in (bar.open, bar.high, bar.low, bar.close)]
    if not all(math.isfinite(x) and x > 0 for x in prices):
        return None
    volume = float(bar.volume)
    return [int(stamp.timestamp() * 1000), *prices,
            volume if math.isfinite(volume) and volume >= 0 else None]


def contract(symbol):
    if symbol in INDICES:
        return Index(symbol, "CBOE", "USD")
    return Stock(symbol.replace(".", " "), "SMART", "USD")


async def subscribe(ib, symbol, daily):
    def publish(bars, update=False):
        rows = [row for b in bars if (row := candle(b, daily)) is not None]
        if rows:
            emit("bars", symbol=symbol, daily=daily, rows=rows, update=update)
        return len(rows)

    def changed(bars, new_bar):
        # An update replaces the entire partial bar, including cumulative volume.
        publish(bars[-2:] if new_bar else bars[-1:], True)

    try:
        bars = await ib.reqHistoricalDataAsync(
            contract(symbol), endDateTime="", durationStr="1 Y" if daily else "2 D",
            barSizeSetting="1 day" if daily else "1 min", whatToShow="TRADES",
            useRTH=daily or symbol in INDICES, formatDate=2,
            keepUpToDate=not daily, timeout=35)
        if not publish(bars):
            raise ValueError("empty")
        if not daily:
            bars.updateEvent += changed
    except Exception as exc:
        emit("missing", symbol=symbol, daily=daily, code=getattr(exc, "code", 0))


async def run(symbol, port, client, channel="chart"):
    if not (re.fullmatch(r"[A-Z][A-Z0-9.-]{0,14}", symbol)
            and 1 <= port <= 65535 and 1 <= client <= 2147483647):
        raise ValueError("Invalid settings")
    ib = IB()
    ib.RaiseRequestErrors = True
    ended = asyncio.Event()
    options = None
    service = None

    def error(req_id, code, message, instrument):
        # Never pass account, login or broker diagnostic strings to the WebView.
        if code in (1100, 1101, 1300, 326, 502, 504):
            emit("lost", code=code)
            ended.set()
        elif options and getattr(instrument, "secType", "") == "OPT":
            if code in (101, 200, 354, 420, 10089, 10167, 10168, 10186, 10197):
                options.denied(instrument)
        elif code in (162, 200, 354, 420, 10089, 10090, 10167, 10168, 10186, 10197, 10225):
            emit("warning", symbol=getattr(instrument, "symbol", ""), code=code)

    ib.errorEvent += error
    ib.disconnectedEvent += ended.set
    try:
        await ib.connectAsync("127.0.0.1", port, clientId=client, timeout=10,
                              readonly=True, fetchFields=StartupFetchNONE)
        ib.reqMarketDataType(1)
        if channel in ("both", "options"):
            options = OptionFeed(ib, contract(symbol), symbol, emit)
            service = asyncio.create_task(options.serve())
        emit("connected")
        reference = "SOXX" if symbol == "SOXX" else "SPY"
        instruments = dict.fromkeys([symbol, "VIX", reference, "UUP", "TNX"])
        if channel != "options":
            jobs = [subscribe(ib, name, False) for name in instruments]
            jobs += [subscribe(ib, name, True) for name in dict.fromkeys([symbol, reference])]
            await asyncio.gather(*jobs)
        emit("ready")
        while not ended.is_set():
            try:
                await asyncio.wait_for(ended.wait(), 25)
            except asyncio.TimeoutError:
                await asyncio.wait_for(ib.reqCurrentTimeAsync(), 10)
                emit("heartbeat")
    finally:
        if service:
            service.cancel()
            await asyncio.gather(service, return_exceptions=True)
        ib.disconnect()


if __name__ == "__main__":
    logging.disable(logging.CRITICAL)
    try:
        asyncio.run(run(sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4] if len(sys.argv)>4 else "chart"))
    except Exception:
        emit("lost", code=0)
        sys.exit(1)
