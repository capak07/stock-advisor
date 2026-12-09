# Pre & after hours: Price now's change from the close (2026-12-08)

A small change, approved by the owner on 2026-12-08 ("yes build it").

## Why

The owner saw AUID at "+39% after hours" on Wealthsimple. Pre & after hours showed the same price ($0.5553) but only
its change since the 7:30 PM listing price (−2.2%), so the page didn't match what a broker shows. In the owner's words:
"It should show price after the market close like after 4pm like on wealthsimple I see 39% after hours".

## What changes

Under each Price now on Pre & after hours (the lists' newest list and the Pre-market forecast card), a new line comes
before the existing "since listed" / "since first trade" line. It shows the latest trade's change from the close a
broker measures it from, labelled by the session of that trade:

- after the regular session: from that day's close, "after hours" (AUID: "+39.2% after hours");
- before it: from the last close, "pre-market";
- during it: from the previous close, "today".

```
Price now
$0.5553
+39.2% after hours      ← new
−2.2% since listed      ← as before
```

## How

- `lib/extended-now.ts` `parseExtendedNow` adds `fromClose: { close, session }` to the quote, from the Yahoo chart
  answer the page already fetches. The session comes from the latest traded bar's New York time against the regular
  hours: the regular period of that bar's day from Yahoo's `tradingPeriods` (the chart's own days) or
  `currentTradingPeriod`, so a 1:00 PM early close counts; else 9:30 AM to 4:00 PM. The close is Yahoo's
  `regularMarketPrice` for after hours (its `regularMarketTime` must be the bar's day) and for pre-market (its time
  must be an earlier day), and the first positive of `chartPreviousClose` and `previousClose` during the day. The
  bar starting at the close at the close's own price is the closing print, not an after-hours trade: it reads as the
  day ("today"), not "0.0% after hours". If Yahoo leaves the close out or its time doesn't fit, there is no line.
- A regular-session trade from a day before the answer's day names its day ("+6.1% on Tue"), not "today". The
  list's price answer is stamped with the server's time, as the forecast's (the browser tests pin it).
- `lib/extended.ts` `fromCloseLine` turns it into the text, the tone and a title ("From the day's close", "From the last
  close", "From the previous close"). `components/extended/CloseLine.tsx` renders it in both cells.
- One page note now says what Price now's changes are measured from.

## Not changed

The Move column, the results, the record and the settling are unchanged, and nothing is stored. +5% Chance and Spike
watch are untouched. The after-hours list still appears at 7:30 PM. Between 4:00 and 7:30 PM the newest list is the
morning's pre-market list, and its Price now already updates every minute until 8:00 PM, so it now shows each stock's
after-hours change.

## Approaches considered

- **Yahoo's close from the same chart answer (chosen):** no new request, and it matches a broker's figure.
- **The list's stored base close:** right for tonight's after-hours list, but wrong on the morning list after 4 PM,
  because that close is the day before's.
- **Replacing "since listed":** the lists are settled from the listing price, so that line stays.

## To check live

On the first pre-market morning (from 4:00 AM), check that a listed stock's "pre-market" % matches a broker's. The
pre-market case relies on Yahoo's `regularMarketTime` still being the last close's.
