Market Truths for Windows
=========================

Markets, the economy, credit, the Fed and the news in one window, built from
public data by fixed rules. No AI, no account, no tracking.
Not investment advice.


START IT
--------
Installer: run MarketTruths-Setup-<version>.exe. It installs for your Windows
user only (no administrator rights) and adds Market Truths to the Start menu.

Portable: unzip the folder anywhere, for example Documents\Market Truths, and
double-click MarketTruths.exe. Keep the _internal folder next to it.

The first time, Windows may say "Windows protected your PC" because the
program is not code-signed. Click "More info", then "Run anyway".


WHAT IT DOES
------------
- Opens with the last data it has, then refreshes while it is open: new prices and
  Treasury yields every minute while US markets are open (Settings offers 1 to 60
  minutes), at most every 5 minutes on weekdays from 4 a.m. to 8 p.m. ET, and every
  15 minutes at night, at weekends and on market holidays.
  Change the pace under More > Install and share > Settings.
- Reads only public sources: FRED (St. Louis Fed), the Federal Reserve, the
  New York Fed, the U.S. Treasury, the FDIC, the CFTC, Cboe, BEA, Yahoo Finance
  prices and about 40 news feeds. The Sources page shows each one and whether
  it answered on the last run.
- Keeps its data, settings and log in %LOCALAPPDATA%\MarketTruths.


NEEDS
-----
- Windows 10 (version 1809 or later) or Windows 11, 64-bit.
- Microsoft Edge WebView2 Runtime. It comes with Windows 11 and most Windows 10
  PCs. If the window stays blank, install it from
  https://developer.microsoft.com/microsoft-edge/webview2/
- An internet connection to refresh. Without one it shows the last data.


ON A PHONE
----------
Open https://g105g.github.io/market-truths/ and choose "Add to Home Screen".
That version updates itself in the cloud about every 5 minutes during the US market
day (the shortest step GitHub allows) and hourly at other times.


REMOVE IT
---------
Installed: Settings > Apps > Installed apps > Market Truths > Uninstall.
It asks whether to delete the saved data too.

Portable: delete the folder. To remove the saved data as well, delete
%LOCALAPPDATA%\MarketTruths.


Source code and new versions: https://github.com/G105g/market-truths
