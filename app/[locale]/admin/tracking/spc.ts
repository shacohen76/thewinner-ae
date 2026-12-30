// ============================================
// Markets tab: SPC income (Amazon "Sponsored Products for Creators", paid per click) and the number check
// Created: 2026-12-25 (MP2, owner: "each one is separated 100%")
//
// SPC is a separate earning program at Amazon (Creator Connections), next to Products (commission) and Bounties.
// It is NEVER part of the commission in this panel. No hours exist; past days keep changing, so SPC starts at Yesterday.
// One SPC amount belongs to exactly one bucket: a campaign's own tag, an older shared tag, or "hidden" (Amazon does not
// show rows of low-volume tags; hidden = Amazon's total − the rows it shows). The three always add up to Amazon's total.
// ============================================

export interface SpcPeriod {
  from: string; to: string; total: number; clicks: number;                                   // Amazon's own total of the period
  campaigns: { campaign_id: string; tag: string; clicks: number; amount: number }[];
  shared: { amount: number; clicks: number; tags: number }; hidden: { amount: number; clicks: number };
  clash: string[];                                                                          // tags listed twice or tied to 2+ campaigns
}
export interface SpcMarket {
  currency: string; last_day: string; days: Record<string, number>; periods: SpcPeriod[];
  programs: { from: string; to: string; total: number; products: number; bounties: number; spc: number } | null;
}
export interface SpcData { read_at: string; markets: Record<string, SpcMarket> }
interface RawPeriod { from: string; to: string; total: number; clicks: number; tags: { tag: string; clicks: number; amount: number }[] }
export interface SpcRaw { read_at: string; markets: Record<string, Omit<SpcMarket, 'periods'> & { periods: RawPeriod[] }> }

const c2 = (v: number) => Math.round(v * 100) / 100;

// raw Amazon rows + our campaign tags (tag_pool, gcmp) -> one bucket per amount
export function buildSpc(raw: SpcRaw, tagRows: { tag_id: string; campaign_id: string | number }[]): SpcData {
  const owner = new Map<string, Set<string>>();
  for (const r of tagRows) owner.set(r.tag_id, (owner.get(r.tag_id) ?? new Set()).add(String(r.campaign_id)));
  const markets: SpcData['markets'] = {};
  for (const [mk, m] of Object.entries(raw.markets)) {
    markets[mk] = { ...m, periods: m.periods.map(p => {
      const seen = new Set<string>(), clash: string[] = [], campaigns: SpcPeriod['campaigns'] = [], shared = { amount: 0, clicks: 0, tags: 0 };
      for (const t of p.tags) {
        const own = Array.from(owner.get(t.tag) ?? []);
        if (seen.has(t.tag) || own.length > 1) clash.push(t.tag);
        seen.add(t.tag);
        if (own.length === 1) campaigns.push({ campaign_id: own[0], ...t });
        else { shared.amount += t.amount; shared.clicks += t.clicks; shared.tags++; }
      }
      const sum = (k: 'amount' | 'clicks') => campaigns.reduce((a, c) => a + c[k], 0) + shared[k];
      return { from: p.from, to: p.to, total: p.total, clicks: p.clicks, campaigns, clash, shared: { ...shared, amount: c2(shared.amount) },
        hidden: { amount: c2(p.total - sum('amount')), clicks: p.clicks - sum('clicks') } };
    }) };
  }
  return { read_at: raw.read_at, markets };
}

// one market's SPC inside from…to, in the market's currency. null = this market has no SPC reading.
export function spcView(S: SpcData | null | undefined, market: string, from: string, to: string) {
  const m = S?.markets[market];
  if (!m) return null;
  const inside = Object.entries(m.days).filter(([d]) => d >= from && d <= to);
  return { m, amount: c2(inside.reduce((a, [, v]) => a + v, 0)), period: m.periods.find(p => p.from === from && p.to === to) ?? null,
    // Amazon has nothing yet for the period's days (e.g. US yesterday): say "not in yet", not 0
    notIn: from > m.last_day, dayOf: (d: string) => (d > m.last_day ? null : m.days[d] ?? 0),
    fresh: (d: string) => d <= m.last_day && (Date.parse(m.last_day) - Date.parse(d)) / 864e5 < 3 };
}
export type SpcView = NonNullable<ReturnType<typeof spcView>>;

export interface Check { ok: boolean | null; name: string; text: string }   // null = could not be checked
// the owner's question: does every number belong to exactly one place? Amounts in the market's own currency, as on Amazon's page.
export function numberChecks(a: { sv: SpcView | null; f: (v: number) => string; ils: (v: number) => string;
  spendMarket: number | null; spendCamps: number | null; prodMarket: number | null; prodCamps: number | null;
  prodSplit?: { other: number; old: number; missing: string[]; live: boolean; hourly?: number } | null }): Check[] {
  const out: Check[] = [], { sv, f } = a, near = (x: number, y: number, t = 0.011) => Math.abs(x - y) <= t;
  if (sv) {
    const g = sv.m.programs, p = sv.period, dm = (d: string) => `${+d.slice(8)}/${+d.slice(5, 7)}`;
    out.push(!g ? { ok: null, name: 'Products and SPC are separate', text: 'Amazon’s totals were not read' }
      : { ok: near(g.products + g.bounties + g.spc, g.total), name: 'Products and SPC are separate',
        text: `Amazon ${dm(g.from)}–${dm(g.to)}: products ${f(g.products)} + SPC ${f(g.spc)} + bounties ${f(g.bounties)} = ${f(c2(g.products + g.bounties + g.spc))} · Amazon’s total ${f(g.total)}` });
    if (!p) out.push({ ok: null, name: 'SPC adds up by day', text: 'Amazon’s total for this exact period was not read' });
    else {
      const cs = c2(p.campaigns.reduce((s, c) => s + c.amount, 0));
      out.push({ ok: near(sv.amount, p.total), name: 'SPC adds up by day', text: `days ${f(sv.amount)} · Amazon’s total ${f(p.total)}` });
      out.push({ ok: p.hidden.amount >= -0.011 && p.hidden.clicks >= 0, name: 'SPC adds up by campaign',
        text: `campaigns ${f(cs)} + older shared tags ${f(p.shared.amount)} + hidden by Amazon ${f(p.hidden.amount)} = ${f(p.total)}` });
      out.push({ ok: !p.clash.length, name: 'One tag, one campaign',
        text: p.clash.length ? `counted twice: ${p.clash.join(', ')}` : `${p.campaigns.length} campaign tag${p.campaigns.length === 1 ? '' : 's'} with SPC, none used twice` });
    }
  }
  if (a.spendMarket != null && a.spendCamps != null)
    out.push({ ok: near(a.spendMarket, a.spendCamps, Math.max(1, a.spendMarket * 0.005)), name: 'Spend adds up by campaign', text: `campaigns ${a.ils(a.spendCamps)} · market ${a.ils(a.spendMarket)}` });
  if (a.prodMarket != null && a.prodSplit?.hourly && a.prodCamps != null) {   // newer orders from the hourly report can come out of "Other", so Other + not split yet is one number
    const { old, hourly } = a.prodSplit, rest = a.prodMarket - a.prodCamps - old;
    out.push({ ok: rest >= -1 ? null : false, name: 'Product sales add up by campaign',
      text: `campaigns ${a.ils(a.prodCamps)} (${a.ils(hourly)} of it not final) + other tags ${a.ils(old)} + ${rest >= -1 ? `hidden by Amazon or not split yet ${a.ils(Math.max(0, rest))}` : `two readings differ by ${a.ils(-rest)}`} · market ${a.ils(a.prodMarket)}` });
  } else if (a.prodMarket != null && a.prodSplit && a.prodCamps != null) {   // up to 7 days: Amazon's own split, day by day
    const { other, old, missing, live } = a.prodSplit, rest = a.prodMarket - a.prodCamps - other - old;
    out.push({ ok: near(rest, 0, 1) ? true : rest > 0 && (missing.length || live) ? null : false, name: 'Product sales add up by campaign',
      text: `campaigns ${a.ils(a.prodCamps)} + hidden by Amazon ${a.ils(other)} + other tags ${a.ils(old)}`
        + (missing.length ? ` + not split yet (${missing.join(', ')}) ${a.ils(rest)}` : near(rest, 0, 1) ? '' : live && rest > 0 ? ` + ${other > 0 ? 'newer' : 'newer or hidden'} sales, not split yet ${a.ils(rest)}` : rest > 0 && !other ? ` · not in Amazon's tag list ${a.ils(rest)}` : ` · two readings differ by ${a.ils(Math.abs(rest))}`) + ` · market ${a.ils(a.prodMarket)}` });
  } else if (a.prodMarket != null)
    out.push(a.prodCamps == null ? { ok: null, name: 'Product sales fit the market', text: 'loading…' }
      : { ok: a.prodCamps <= a.prodMarket + 1, name: 'Product sales fit the market', text: a.prodCamps <= a.prodMarket + 1
        ? `campaigns ${a.ils(a.prodCamps)} + not tied ${a.ils(a.prodMarket - a.prodCamps)} = market ${a.ils(a.prodMarket)}`
        : `campaigns ${a.ils(a.prodCamps)} is more than the market’s ${a.ils(a.prodMarket)}. Amazon’s per-tag report can add older sales late, all on one day. For sales by campaign use 30 days or Month` });
  return out;
}
