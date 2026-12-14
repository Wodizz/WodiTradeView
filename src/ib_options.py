"""Read-only TWS option discovery, live quotes and extra-expiry open interest."""
import asyncio
import json
import math
import os
import threading
from datetime import datetime
from zoneinfo import ZoneInfo

from ib_async import Option

NY = ZoneInfo("America/New_York")
# Leave capacity for the chart, reference instruments and other TWS windows.
WINDOW_LIMIT = 82
OI_BATCH = 6


def number(value, minimum=0):
    if isinstance(value, (int, float)) and math.isfinite(value) and minimum <= value < 1e15:
        return value
    return None


def millis(value):
    if isinstance(value, datetime) and value.tzinfo:
        return int(value.timestamp() * 1000)
    return 0


def snapshot(ticker, symbol):
    """Never substitute a close, a midpoint or local arrival time for a trade."""
    out = {"symbol": symbol}
    # A live-only request may have no type callback yet. Explicit non-live
    # callbacks and delayed ticks disqualify the whole snapshot.
    if ticker.marketDataType not in (None, 1) or ticker.delayedLastTimestamp or any(
            66 <= t.tickType <= 76 or t.tickType in (80, 81, 82, 83, 88) for t in ticker.ticks):
        return out
    strike_side = ticker.contract.right
    out["oi"] = number(ticker.callOpenInterest if strike_side == "C" else ticker.putOpenInterest)
    out["vol"] = number(ticker.volume)
    stamp = max(millis(ticker.lastTimestamp), millis(ticker.rtTime))
    if stamp and number(ticker.last):
        out.update(t=stamp, last=ticker.last)
    bid, ask = number(ticker.bid), number(ticker.ask)
    if bid and ask and ask >= bid and number(ticker.bidSize) and number(ticker.askSize):
        out["book"] = [bid, ticker.bidSize, ask, ticker.askSize]
    greeks = ticker.modelGreeks
    if greeks:
        out["iv"] = number(greeks.impliedVol) or None
        out["gamma"] = number(greeks.gamma)
        delta = number(greeks.delta, -1)
        if delta is not None and delta <= 1:
            out["delta"] = delta
    return {k: v for k, v in out.items() if v is not None}


class OptionFeed:
    def __init__(self, ib, underlying, symbol, emit):
        self.ib, self.underlying, self.symbol, self.emit = ib, underlying, symbol, emit
        self.root = "SPXW" if symbol == "SPX" else symbol
        self.dates = []
        self.contracts = {}
        self.active = {}
        self.dirty = {}
        self.expiry = None
        self.oi_lock = asyncio.Lock()
        self.commands = asyncio.Queue()
        ib.pendingTickersEvent += self.on_ticks

    async def expirations(self):
        if not self.dates:
            qualified = await self.ib.qualifyContractsAsync(self.underlying)
            if not qualified or not qualified[0]:
                return []
            u = qualified[0]
            chains = await self.ib.reqSecDefOptParamsAsync(u.symbol, "", u.secType, u.conId)
            today = datetime.now(NY).strftime("%Y%m%d")
            self.dates = sorted({d for c in chains if c.underlyingConId == u.conId
                                 and c.tradingClass == self.root and c.multiplier == "100"
                                 for d in c.expirations if len(d) == 8 and d.isdigit() and d >= today})
        return self.dates

    async def window(self, date, spot, scope):
        if date not in self.contracts:
            query = Option(self.underlying.symbol, date, exchange="SMART", currency="USD",
                           tradingClass=self.root, multiplier="100")
            details = await self.ib.reqContractDetailsAsync(query)
            by_code = {}
            for detail in details:
                c = detail.contract
                if (c.secType != "OPT" or c.symbol != query.symbol or c.tradingClass != self.root
                        or c.currency != "USD" or c.multiplier != "100" or not c.conId
                        or c.lastTradeDateOrContractMonth != date or c.right not in ("C", "P")
                        or not number(c.strike)):
                    continue
                # The strike list returned by secDef is a union of all expiries.
                # Only use real, exact, standard contracts for the requested day.
                strike = round(c.strike * 1000)
                if abs(strike - c.strike * 1000) > 1e-5:
                    continue
                code = f"{self.root}{date[2:]}{c.right}{strike}.US"
                c.exchange = "SMART"
                by_code[code] = c
            if not by_code:
                return [], 0
            self.contracts[date] = by_code
        chain = self.contracts[date]
        keys = sorted({c.strike for c in chain.values()}, key=lambda k: (abs(k-spot), k))[:scope]
        order = {k: i for i, k in enumerate(keys)}
        rows = [(code, c) for code, c in chain.items() if c.strike in order]
        rows.sort(key=lambda pair: (order[pair[1].strike], pair[1].right))
        return rows, len(chain)

    def clear(self):
        for _, ticker, _ in self.active.values():
            self.ib.cancelMktData(ticker.contract)
        self.active.clear()
        self.dirty.clear()

    def on_ticks(self, tickers):
        for ticker in tickers:
            item = self.active.get(ticker.contract.conId)
            if not item or item[1] is not ticker:
                continue
            code, _, watch = item
            row = snapshot(ticker, code)
            if watch and "last" in row:
                trades = [t for t in ticker.ticks if t.tickType == 77]
                # rtTime refers to the last RT trade in this network packet.
                if trades and millis(ticker.rtTime) and number(trades[-1].price) and number(trades[-1].size):
                    row["trades"] = self.dirty.get(code, {}).get("trades", []) + [
                        [millis(ticker.rtTime), trades[-1].price, trades[-1].size]]
            if "trades" not in row and "trades" in self.dirty.get(code, {}) and "last" in row:
                row["trades"] = self.dirty[code]["trades"]
            self.dirty[code] = row

    def denied(self, instrument):
        item = self.active.get(getattr(instrument, "conId", 0))
        if item:
            self.dirty[item[0]] = {"symbol": item[0]}

    async def open_window(self, request):
        dates = await self.expirations()
        if not dates:
            return {}
        spot = request["spot"]
        if not spot:
            # No chart quote yet. Only use the underlying for strike selection.
            bars = await self.ib.reqHistoricalDataAsync(
                self.underlying, endDateTime="", durationStr="2 D", barSizeSetting="1 day",
                whatToShow="TRADES", useRTH=True, formatDate=2, timeout=4)
            if not bars or not number(bars[-1].close):
                return {}
            spot = bars[-1].close
        date = request["expiry"].replace("-", "") or dates[0]
        rows, total = await self.window(date, spot, request["scope"])
        self.clear()
        self.expiry = date
        monitored = set()
        for code, c in rows[:WINDOW_LIMIT]:
            watch = c.strike in monitored or len(monitored) < request["watch"]
            if watch:
                monitored.add(c.strike)
            ticker = self.ib.reqMktData(c, "101,375" if watch else "101", False, False)
            self.active[c.conId] = (code, ticker, watch)
        return {"dates": dates, "expiry": date, "total": total, "spot": spot,
                "rows": [[code, c.strike, c.right] for code, c in rows]}

    async def extra_oi(self, request):
        async with self.oi_lock:
            date = request["expiry"].replace("-", "")
            rows, _ = await self.window(date, request["spot"], request["scope"])
            output = []
            for i in range(0, len(rows), OI_BATCH):
                live = []
                try:
                    for code, c in rows[i:i+OI_BATCH]:
                        if c.conId in self.active:
                            continue
                        live.append((code, self.ib.reqMktData(c, "101", False, False)))
                    for _ in range(8):
                        await asyncio.sleep(.15)
                        if all("oi" in snapshot(t, code) for code, t in live):
                            break
                    for code, ticker in live:
                        c = ticker.contract
                        output.append([code, c.strike, c.right, snapshot(ticker, code).get("oi")])
                finally:
                    for _, ticker in live:
                        self.ib.cancelMktData(ticker.contract)
            return output

    async def handle(self, request):
        reply = {"id": request["id"]}
        try:
            if request["method"] == "ibkr.window":
                reply["result"] = await asyncio.wait_for(self.open_window(request), 12)
            elif request["method"] == "ibkr.oi":
                reply["result"] = await asyncio.wait_for(self.extra_oi(request), 19)
            else:
                raise ValueError()
        except Exception:
            reply["error"] = {"message": "IBKR option data unavailable"}
        print(json.dumps(reply, allow_nan=False), flush=True)

    async def serve(self):
        loop = asyncio.get_running_loop()

        def read_commands():
            buffer = b""
            while True:
                data = os.read(0, 4096)
                if not data:
                    return
                buffer += data
                while b"\n" in buffer:
                    line, buffer = buffer.split(b"\n", 1)
                    loop.call_soon_threadsafe(self.commands.put_nowait, json.loads(line))

        threading.Thread(target=read_commands, daemon=True).start()
        pending = set()
        try:
            while True:
                try:
                    request = await asyncio.wait_for(self.commands.get(), .2)
                    task = asyncio.create_task(self.handle(request))
                    pending.add(task)
                    task.add_done_callback(pending.discard)
                except asyncio.TimeoutError:
                    pass
                if self.dirty:
                    self.emit("options", expiry=self.expiry, rows=list(self.dirty.values()))
                    self.dirty.clear()
        finally:
            for task in pending:
                task.cancel()
            if self.ib.isConnected():
                self.clear()
