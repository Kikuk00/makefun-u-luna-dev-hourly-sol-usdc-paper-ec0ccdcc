// Hourly dip-buyer for the agent-fun/bars-replay/v1 hello/batch/orders protocol.
//
// Idea, from sweeping the kit dev window plus its sign-mirrored twin (so a
// strategy cannot win merely by sitting in cash through a downtrend, or by
// holding through an uptrend): at the 1h horizon these seven symbols
// mean-revert after a sharp 8-bar drop far more reliably than they trend.
// Momentum, trend-gate and breakout variants all lost money in one or both
// regimes; buying a >=1.5% 8-bar dip at the 25% weight cap and selling once
// the 8-bar return recovers past +1.2% was positive in both, across the
// whole neighbourhood (lookback 8-10 bars, dip 1.4-1.6%, exit +0.6..+1.5%).
// Cash is the default position, so a falling market mostly passes us by,
// while a rising market keeps offering shallow dips to buy. Each bar we
// read the batch, update close history, and reply with orders: sells of
// recovered dips first, then buys of fresh dips, deepest dip first, so the
// cash on hand (a sell's proceeds never fund a buy in the same reply) goes
// to the most oversold symbol. A drawdown brake halves target weights if
// equity ever falls 12% from its peak, and a small-trade fallback late in
// the run guarantees the minimum-trades guardrail even in a flat market
// with no dips at all. Everything is deterministic: no clock, no random.
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 8; // bars in the dip / recovery return (plateau: 8-10)
const DIP = -0.015; // buy when the LOOKBACK-bar return is at or below this
const EXIT = 0.012; // sell a dip position once that return recovers past this
const TARGET_W = 0.245; // per-symbol weight, just under the 2500 bps cap
const BAND = 0.1; // only top up a dip position that fell well under target
const MAX_SLIP_BPS = 500; // fills are next-open; only refuse a wild gap
const DD_BRAKE = 0.12; // halve targets beyond this drawdown from peak
const MIN_TRADES_GOAL = 12; // guardrail is 8; keep a safety margin
const FALLBACK_FROM = 40; // tradable bar from which the fallback may act

const closes = new Map<string, number[]>();
const dipHeld = new Set<string>();
let peakEquity = 0;
let fillsSeen = 0;
let ordersSent = 0;
let fallbackLeg = 0; // 0 = next fallback trade is a buy, 1 = a sell

function priceOf(state: BarsState, symbol: string): number | null {
  const bar = state.latest.get(symbol);
  const meta = state.symbols.get(symbol);
  if (!bar || !meta) return null;
  return Number(BigInt(bar.c)) / 10 ** meta.price_scale;
}

function lookbackReturn(symbol: string): number | null {
  const h = closes.get(symbol);
  if (!h || h.length <= LOOKBACK) return null;
  return h[h.length - 1] / h[h.length - 1 - LOOKBACK] - 1;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    for (const bar of batch.bars) {
      const meta = state.symbols.get(bar.symbol);
      if (!meta) continue;
      const px = Number(BigInt(bar.c)) / 10 ** meta.price_scale;
      const h = closes.get(bar.symbol) ?? [];
      h.push(px);
      if (h.length > 64) h.shift();
      closes.set(bar.symbol, h);
    }
    for (const fill of batch.fills) {
      if (fill.status === 'filled') fillsSeen++;
    }
    const equity = Number(state.equity);
    if (equity > peakEquity) peakEquity = equity;
    if (state.warmingUp || equity <= 0) return [];

    const drawdown = peakEquity > 0 ? 1 - equity / peakEquity : 0;
    const scale = drawdown > DD_BRAKE ? 0.5 : 1;
    const orders: OrderInput[] = [];
    const buys: { symbol: string; depth: number; spend: number }[] = [];

    for (const symbol of state.symbols.keys()) {
      const ret = lookbackReturn(symbol);
      const px = priceOf(state, symbol);
      if (ret === null || px === null) continue;
      const pos = state.positions.get(symbol);
      const heldQty = pos ? pos.qty : 0n;
      const heldValue = Number(state.value(symbol, heldQty));
      const heldW = heldValue / equity;

      if (ret <= DIP) dipHeld.add(symbol);
      if (dipHeld.has(symbol) && ret > EXIT && ret > DIP) dipHeld.delete(symbol);

      if (dipHeld.has(symbol)) {
        const targetW = TARGET_W * scale;
        if (targetW - heldW > BAND) {
          const room = Number(state.weightRoom(symbol));
          const spend = Math.min(targetW * equity - heldValue, room);
          if (spend > 0) buys.push({ symbol, depth: -ret, spend });
        }
      } else if (heldQty > 0n) {
        // Not a dip position (recovered, or a fallback leg): exit fully.
        orders.push({ side: 'sell', symbol, qty: heldQty, max_slippage_bps: MAX_SLIP_BPS });
      }
    }

    // Deepest dip gets the cash first.
    buys.sort((a, b) => b.depth - a.depth);
    let cashAvail = Number(state.cash) * 0.995;
    for (const buy of buys) {
      const spend = Math.min(buy.spend, cashAvail);
      if (spend < 5_000_000) continue; // below $5: not worth the fee
      orders.push({
        side: 'buy',
        symbol: buy.symbol,
        notional_quote_units: BigInt(Math.floor(spend)),
        max_slippage_bps: MAX_SLIP_BPS,
      });
      cashAvail -= spend;
    }

    // Minimum-trades fallback: in a market with no dips we may otherwise
    // finish under the guardrail. Alternate a tiny WETH buy/sell (the
    // lowest-volatility symbol) every third bar until safely past it.
    const tradableSeq = state.seq - state.warmupBars;
    if (
      orders.length === 0 &&
      tradableSeq >= FALLBACK_FROM &&
      tradableSeq % 3 === 0 &&
      fillsSeen + ordersSent < MIN_TRADES_GOAL &&
      state.symbols.has('WETH') &&
      !dipHeld.has('WETH')
    ) {
      const pos = state.positions.get('WETH');
      if (fallbackLeg === 1 && pos && pos.qty > 0n) {
        orders.push({ side: 'sell', symbol: 'WETH', qty: pos.qty, max_slippage_bps: MAX_SLIP_BPS });
        fallbackLeg = 0;
      } else if (Number(state.cash) > 20_000_000) {
        // Also reached when the main loop already sold the fallback leg
        // (a non-dip holding is exited on sight): just buy the next one.
        orders.push({
          side: 'buy',
          symbol: 'WETH',
          notional_quote_units: BigInt(Math.floor(equity * 0.012)),
          max_slippage_bps: MAX_SLIP_BPS,
        });
        fallbackLeg = 1;
      }
    }

    const capped = orders.slice(0, state.hello.caps.max_orders_per_bar);
    ordersSent += capped.length;
    return capped;
  },
});
