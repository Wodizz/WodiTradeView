@echo off
setlocal
set "venv=%LOCALAPPDATA%\WodiTradeView\IBKR-v3"
if not exist "%venv%\Scripts\python.exe" (
  python -m venv "%venv%" || exit /b 1
)
"%venv%\Scripts\python.exe" -I -m pip install --disable-pip-version-check ib_async==3.1.0 || exit /b 1
"%venv%\Scripts\python.exe" -I -c "from ib_async import IB; from ib_async.ib import StartupFetchNONE; print('IBKR market data adapter ready')"
exit /b %errorlevel%
