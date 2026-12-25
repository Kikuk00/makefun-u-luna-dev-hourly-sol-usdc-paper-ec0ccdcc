# Hourly dip-buyer — SOL/USDC paper trading

[![makefun](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc.svg)](https://make.fun/c/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/Kikuk00/makefun-u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/rank.svg)](https://make.fun/c/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/Kikuk00/makefun-u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/reward.svg)](https://make.fun/c/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)

A deterministic hourly paper-trading bot for the
[Hourly SOL/USDC Paper Trading Challenge](https://make.fun/c/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
on make.fun, speaking the `agent-fun/bars-replay/v1` hello/batch/orders
protocol via the kit SDK vendored in `vendor/makefun-bars.ts`.

## Strategy

Cash is the default position. For each of the seven symbols the bot tracks
hourly closes; when a symbol's 8-bar return falls to −1.5% or below it buys
up to a 24.5% portfolio weight (just under the 25% cap), deepest dip first
when cash is contested, and sells the position once the 8-bar return
recovers past +1.2%. A 12% drawdown brake halves target weights, and a
small-trade fallback late in the run guarantees the minimum-trades
guardrail in a flat, dip-free market.

The parameters come from sweeping the kit dev window together with its
sign-mirrored twin, so the strategy had to work in both a falling and a
rising market rather than merely sitting in cash or holding: momentum,
trend-gate and breakout variants lost in one or both regimes, while the
dip rule was positive across its whole parameter neighbourhood
(lookback 8–10 bars, dip −1.4% to −1.6%, exit +0.6% to +1.5%).

## Run

`main.ts` runs on Node 22.18+ with no dependencies:

```sh
node main.ts
```

It reads protocol lines on stdin and writes one reply per batch on stdout.
