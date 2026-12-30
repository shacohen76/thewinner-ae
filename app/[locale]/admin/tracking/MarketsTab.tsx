'use client';
// ============================================
// Admin "Markets" tab — Market Pulse panel v2 (2026-11-15, owner-approved mockup v0.4)
// ============================================
// One readable ROW per market (problems first), sticky filter (region / market chips / hide asleep, saved per
// device), detail opens INLINE under the row, markets without their own Google Ads account show as placeholders
// (they link themselves when an account with the market code in its name appears — no code change).
// Orders (phase 2): seasonality stepper (±1 / ±5 points, live target) and per-campaign budget stepper (nominal,
// account currency). The owner's click + confirm = the GO for that ONE change (owner 11-15); the worker executor
// re-checks the guards, writes Google Ads, reads the value back; this tab shows done / failed with the reason.
// Data: /api/admin/markets (admin_market_pulse RPC, GROUP BY in DB) + /api/admin/markets/orders.
// Everything tunable = Supabase rows (pulse_markets / pulse_settings / pulse_fx). No market list here.
// Clock = each market's Google Ads ACCOUNT time zone (or the row's overrides.time_zone until an account exists).
// ============================================
import { useState, useEffect, useCallback, useMemo, useRef, Fragment } from 'react';
import { numberChecks, spcView, type SpcData, type SpcView } from './spc';
import { Inter } from 'next/font/google';

const inter = Inter({ subsets: ['latin'], display: 'swap' });

type Json = Record<string, unknown>;
interface Mkt {
  market: string; label: string; region: string; tz: string; customer_id: string | null; account_name: string | null;
  acct_currency: string | null; budget_today: number | null; budget_date: string | null; seasonality: number | null;
  currency: string | null; comm_rate: number | null; amazon_program: string | null; overrides: Json | null;
}
interface Hour { market: string; local_date: string; local_hour: number; gads_cost: number | null; gads_clicks: number | null;
  gads_conv: number | null; visitors: number | null; clickouts: number | null; amz_items: number | null;
  amz_revenue: number | null; amz_earnings: number | null }
type Day = Omit<Hour, 'market' | 'local_hour'>;
interface Base { market: string; local_hour: number; normal: number | null; normal_cost?: number | null }
interface Camp { customer_id: string; campaign_id: string; market: string; name: string | null; budget_amount: number | null;
  budget_shared: boolean; spend_today: number | null; spend_date: string | null; updated_at: string;
  bid_type: string | null; bid_target: number | null; strategy_id: string | null }
interface Strat { customer_id: string; strategy_id: string; market: string; name: string | null; strategy_type: string | null;
  target_kind: 'troas' | 'tcpa' | null; target_value: number | null; max_cpc: number | null; campaign_count: number | null; updated_at: string }
type OrderKind = 'seasonality' | 'budget' | 'campaign_target' | 'strategy_target' | 'strategy_max_cpc';
interface Order { id: number; market: string; kind: OrderKind; target_id: string | null; target_name: string | null; target_type: string | null;
  from_value: number; to_value: number; status: 'queued' | 'running' | 'done' | 'failed' | 'expired'; requested_at: string;
  done_at: string | null; read_back: number | null; message: string | null }
interface Alert { market: string; rule: string; message: string; sent_at: string }
interface Status { market: string; job_last_run: string | null; job_last_error: string | null; amazon_last_read: string | null;
  // job v1.3: Amazon's own "today" report (by date, all tags of the program), exact
  amz_today_date?: string | null; amz_today_items?: number | null; amz_today_revenue?: number | null; amz_today_read_at?: string | null }
interface Pulse {
  generated_at: string; settings: Json; markets: Mkt[]; unmatched_accounts: { customer_id: string; account_name: string | null }[];
  today: Hour[]; baseline: Base[]; month: Day[]; fx: { currency: string; to_ils: number }[]; comm_actual: { program: string; rate: number | null }[];
  amazon_mtd?: { market: string; items: number | null; revenue: number | null; earnings: number | null; last_new_order: string | null }[];
  status?: Status[]; campaigns?: Camp[]; bid_strategies?: Strat[]; orders?: Order[]; alerts?: Alert[];
  campaign_daily?: CampDay[];   // job v1.4: last 3 days for all markets; the month for ?market=
  // owner 11-28: the multi-geo Global account. Its campaigns sit in `campaigns` / `campaign_daily` under the market
  // of their geo (customer_id = the Global account); seasonality is one adjustment per geo inside that account.
  untagged_campaigns?: { campaign_id: string; market: string; name: string | null; customer_id: string; tag: string | null }[] | null;   // route v1.4; null = not checked
  global_accounts?: GAcct[]; geo_seasonality?: GeoSeas[]; global_hours?: GHour[];   // route v1.3: today's Global hours, market clock
}
interface GHour { customer_id: string; campaign_id: string; market: string; local_date: string; local_hour: number; cost: number | null; clicks: number | null; conv: number | null }
interface GAcct { customer_id: string; account_name: string | null; currency: string | null; time_zone: string | null }
interface GeoSeas { customer_id: string; market: string; seasonality: number | null; account_seasonality: number | null; read_at: string | null }
// job v1.4: Google Ads per campaign per account day; conv = the "Clickouts" conversion
interface CampDay { customer_id: string; campaign_id: string; local_date: string; market: string; name: string | null;
  cost: number | null; clicks: number | null; conv: number | null; impressions?: number | null;
  on_market_day?: boolean }   // 12-21: a Global row re-counted from its hours into the MARKET's day (route v1.2)
// v1.8 (12-15): one campaign's hours (pulse_campaign_hours)
interface CHRow { local_date: string; local_hour: number; cost: number | null; clicks: number | null; conv: number | null; impressions: number | null }
// Round 2 (owner 11-21): ONE period switch for the whole tab. Today = live (admin_market_pulse); the rest come from
// admin_market_pulse_range(31) = per market per day for the last 31 account days + yesterday by hour + campaign days.
type Per = 'today' | 'yday' | '3' | '7' | '14' | '30' | 'month';
const PERS: [Per, string][] = [['today', 'Today'], ['yday', 'Yesterday'], ['3', '3 days'], ['7', '7 days'], ['14', '14 days'], ['30', '30 days'], ['month', 'Month']];
const PER_LABEL = Object.fromEntries(PERS) as Record<Per, string>;
// MP2 12-15 (PS 17 method, owner OK 12-14): Amazon orders per campaign, ₪, from pulse_campaign_orders(d0, d1).
// exact = the order's visitor pool held ONLY this campaign; upto = exact + every order it may have brought (overlaps: never add up).
interface COCamp { campaign_id: string; campaign_market: string | null; campaign_name: string | null; exact: number; upto: number;
  exact_items: number; upto_only_items: number; tag_markets: string[];
  tag_on?: boolean; tag_market?: string | null; tag_exact?: number; tag_items?: number;      // hourly (12-30) = the part of tag_exact newer than Amazon's one-day read, not final
  hourly?: number; hourly_items?: number; hourly_at?: string; kept?: number; kept_items?: number }      // kept = from the hourly report, hidden in the day view · 12-18: the campaign's own Amazon tag (market switch ON)
interface COMkt { market: string; total: number; exact: number; upto_only: number; nl_no_id: number; nl_unmatched: number;
  nl_static: number; nl_unreconciled: number; not_linked: number; campaign_tags_on?: boolean; tag_exact?: number;
  split?: 'day'; other?: number; old_tags?: number; missing?: string[]; read_at?: string | null; tags_read_at?: string | null; hourly?: number; hourly_items?: number; hourly_at?: string | null; final?: boolean }   // 12-27: up to 7 days = Amazon's by-tag report, day by day
interface AGEst { campaign_id: string; ad_group_id: string | null; ad_group_name: string | null; estimate: number; shares: number }
interface CampOrders { from: string; to: string; earliest: string; clamped: boolean; markets: COMkt[]; campaigns: COCamp[]; data_until?: string | null;
  adgroups?: AGEst[] }
interface RevByClick { time_zone: string; days: { local_date: string; revenue: number; items: number }[];   // days = Amazon's report day
  hours: { local_date: string; local_hour: number; revenue: number }[] }                                  // hours = click hour, that day's clicks only
type COState = CampOrders | 'loading' | 'error';
interface Range { generated_at: string; days_back: number; days: (Day & { market: string })[]; yesterday: Hour[]; campaign_daily: CampDay[]; global_hours?: GHour[] }   // global_hours = yesterday's
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const perFrom = (today: string, per: Per) => per === 'today' ? today : per === 'yday' ? addDays(today, -1)
  : per === 'month' ? today.slice(0, 8) + '01' : addDays(today, 1 - Number(per));
const perTo = (today: string, per: Per) => (per === 'yday' ? addDays(today, -1) : today);
const dm = (d: string) => `${d.slice(8)}/${d.slice(5, 7)}`;
// Avg. CPC / cost per clickout / clickout rate (owner 11-15: same as the Google Ads columns)
const ratio = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null || !b ? null : a / b);
const ROAS_TYPES = ['MAXIMIZE_CONVERSION_VALUE', 'TARGET_ROAS'], CPA_TYPES = ['MAXIMIZE_CONVERSIONS', 'TARGET_CPA'];
const roasTxt = (v: number | null | undefined) => (v == null ? '—' : Math.round(v * 100) + '%');
const cur2 = (c: string | null | undefined, v: number | null | undefined) => (v == null || !isFinite(v) ? '—' : (v < 0 ? '−' : '') + sym(c).trim() + Math.abs(v).toFixed(2));

const REG: Record<string, { label: string; color: string }> = {
  gulf: { label: 'Gulf', color: '#6ee7b7' }, europe: { label: 'Europe', color: '#93c5fd' },
  americas: { label: 'Americas', color: '#d8b4fe' }, apac: { label: 'Asia-Pacific', color: '#fcd34d' }, other: { label: 'Other', color: '#c3cbe0' },
};
const SYM: Record<string, string> = { ILS: '₪', USD: '$', GBP: '£', EUR: '€', CAD: 'C$', AUD: 'A$', JPY: '¥', BRL: 'R$', SGD: 'S$' };
const sym = (c: string | null | undefined) => (c ? SYM[c] ?? c + ' ' : '');
const n0 = (v: number | null | undefined) => (v == null || !isFinite(v) ? '—' : Math.round(v).toLocaleString('en-US'));
const n1 = (v: number | null | undefined) => (v == null || !isFinite(v) ? '—' : (Math.round(v * 10) / 10).toFixed(1));
const pct = (v: number | null | undefined) => (v == null || !isFinite(v) ? '—' : Math.round(v * 100) + '%');
const money = (c: string | null | undefined, v: number | null | undefined) =>
  v == null || !isFinite(v) ? '—' : (v < 0 ? '−' : '') + sym(c) + n0(Math.abs(v));
const signed = (c: string | null | undefined, v: number | null | undefined) => (v == null || !isFinite(v) ? '—' : (v >= 0 ? '+' : '') + money(c, v));
// percent, whole numbers — except the ±0.1% stop around zero (owner 11-15: Google Ads takes no exact 0%;
// the decimal is ONLY for passing 0, everything else is rounded): ×1.001 = "+0.1%", ×1.17 = "+17%"
const sp = (v: number) => {
  const a = Math.abs(v);
  const t = a > 0 && a < 1 ? (Math.round(a * 10) / 10).toFixed(1) : String(Math.round(a));
  return (v < 0 && t !== '0' ? '−' : '+') + t + '%';
};
const pad = (n: number) => String(n).padStart(2, '0');
const num = (v: unknown, d: number) => (typeof v === 'number' ? v : v == null || v === '' ? d : Number(v));
const IL = 'Asia/Jerusalem';
function localNow(tz: string) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
  const g = (t: string) => p.find(x => x.type === t)?.value ?? '0';
  return { date: `${g('year')}-${g('month')}-${g('day')}`, h: Number(g('hour')) % 24, m: Number(g('minute')) };
}
const ageH = (iso: string | null | undefined) => (iso ? (Date.now() - new Date(iso).getTime()) / 3.6e6 : null);
const agoTxt = (h: number | null) => (h == null ? '—' : h < 1 ? `${Math.round(h * 60)} min ago` : `${h.toFixed(1)} h ago`);
const ilTime = (iso: string | null | undefined) => (iso ? new Intl.DateTimeFormat('en-GB', { timeZone: IL, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) : '—');
// owner 12-27: a change shows its day, not only the hour: "Today 27/12 · 15:31", "Yesterday …", "2 days ago …" (Israel days, like the hour)
const ilDay = (t: string | number) => new Intl.DateTimeFormat('en-CA', { timeZone: IL, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
const ilWhen = (iso: string | null | undefined) => { if (!iso) return '—';
  const d = ilDay(iso), n = Math.round((Date.parse(ilDay(Date.now())) - Date.parse(d)) / 864e5);
  return `${n <= 0 ? 'Today' : n === 1 ? 'Yesterday' : `${n} days ago`} ${dm(d)} · ${ilTime(iso)}`; };

type St = 'flowing' | 'stuck' | 'watch' | 'waking' | 'asleep';
const ST_LABEL: Record<St, string> = { flowing: 'Flowing', stuck: 'Stuck', watch: 'Watch quality', waking: 'Waking', asleep: 'Asleep' };
const ST_CLS: Record<St, string> = {
  stuck: 'bg-red-400/15 text-red-400', watch: 'bg-amber-400/15 text-amber-400', flowing: 'bg-emerald-400/15 text-emerald-400',
  waking: 'bg-slate-400/15 text-slate-300', asleep: 'bg-slate-400/15 text-slate-400',
};
const ST_DOT: Record<St, string> = { stuck: '#f87171', watch: '#fbbf24', flowing: '#34d399', waking: '#94a0bd', asleep: '#94a0bd' };

interface HourRow { h: number; vis: number | null; norm: number; outs: number | null; cost: number | null; clicks: number | null;
  conv: number | null; items: number | null; rev: number | null; earn: number | null; now: boolean; fut: boolean; lag: boolean }

function derive(m: Mkt, P: Pulse) {
  const S = (k: string, d: number) => num((m.overrides as Json | null)?.[k] ?? P.settings[k], d);
  const L = localNow(m.tz);
  const byH = new Map(P.today.filter(r => r.market === m.market).map(r => [r.local_hour, r]));
  const bH = new Map(P.baseline.filter(b => b.market === m.market).map(b => [b.local_hour, b]));
  const lagH = S('amazon_lag_h', 3);
  // Earnings: Amazon's today report has none, so ≈ revenue × commission % (pulse_markets.comm_rate row);
  // cells that still carry a real amz_earnings value (older by-tag rows) keep it.
  const comm = m.comm_rate == null ? null : num(m.comm_rate, 0);
  const estEarn = (r: Hour | undefined) => (r?.amz_earnings != null ? num(r.amz_earnings, 0) : comm == null ? 0 : num(r?.amz_revenue, 0) * comm);
  const hours: HourRow[] = Array.from({ length: 24 }, (_, h) => {
    const r = byH.get(h); const fut = h > L.h;
    return { h, fut, now: h === L.h, lag: !fut && h > L.h - lagH, vis: fut ? null : r?.visitors ?? 0, outs: fut ? null : r?.clickouts ?? 0,
      norm: num(bH.get(h)?.normal, 0), cost: fut || !m.customer_id ? null : num(r?.gads_cost, 0), clicks: fut ? null : num(r?.gads_clicks, 0),
      conv: fut ? null : num(r?.gads_conv, 0), items: fut ? null : num(r?.amz_items, 0), rev: fut ? null : num(r?.amz_revenue, 0),
      earn: fut ? null : estEarn(r) };
  });
  const sum = (k: keyof HourRow) => hours.reduce((a, x) => a + (typeof x[k] === 'number' ? (x[k] as number) : 0), 0);
  const hasAcct = !!m.customer_id;
  const spend = hasAcct ? sum('cost') : null;
  const budget = hasAcct && m.budget_date === L.date ? num(m.budget_today, 0) : null;
  const used = budget && spend != null ? spend / budget : null;
  const nc = (h: number) => num(bH.get(h)?.normal_cost, 0);
  const totC = Array.from({ length: 24 }, (_, h) => nc(h)).reduce((a, b) => a + b, 0);
  let by = 0; for (let h = 0; h < L.h; h++) by += nc(h); by += nc(L.h) * L.m / 60;
  const normBy = totC > 0 ? by / totC : null;
  const w = 1 - L.m / 60, prev = hours[L.h - 1];
  const v60 = Math.round((hours[L.h].vis ?? 0) + (prev ? (prev.vis ?? 0) * w : 0));
  const o60 = Math.round((hours[L.h].outs ?? 0) + (prev ? (prev.outs ?? 0) * w : 0));
  const n60 = Math.round((hours[L.h].norm * L.m / 60 + (prev ? prev.norm * w : 0)) * 10) / 10;
  const c60 = v60 ? o60 / v60 : null;
  let st: St = 'flowing';
  if (L.h >= S('night_from', 23) || L.h < S('waking_from', 7)) st = 'asleep';
  else if (L.h < S('judge_from', 9)) st = 'waking';
  else if (n60 >= S('stuck_min_normal', 2) && v60 < S('stuck_ratio', 0.5) * n60) st = 'stuck';
  else if (v60 >= S('watch_min_visitors', 3) && c60 != null && c60 < S('watch_clickout', 0.2)) st = 'watch';
  const fx = (c: string | null) => P.fx.find(f => f.currency === c)?.to_ils ?? null;
  const fxA = fx(m.currency), fxAcc = fx(m.acct_currency ?? 'ILS');
  const toAcct = (v: number | null) => (v == null || fxA == null || fxAcc == null ? null : (v * fxA) / fxAcc);
  const status = P.status?.find(s => s.market === m.market) ?? null;
  const readAge = ageH(status?.amazon_last_read);
  // Round 2 (owner 11-21 "cost and revenue are not aligned by day"): Amazon is paired with the SAME date as the cost.
  // The job writes Amazon's day into that day's cells (a late order goes to Amazon's own day), so the cells of date D
  // = Amazon's total for D. Amazon's own today report is used only when its date IS the account's today.
  // When Amazon is still on the previous day, today shows "not in yet" and that day's pair stays under Yesterday.
  const tday = status?.amz_today_read_at ? { date: status.amz_today_date ?? null, items: num(status.amz_today_items, 0), rev: num(status.amz_today_revenue, 0) } : null;
  const same = !!tday && tday.date === L.date;
  const items = same ? tday!.items : sum('items'), rev = same ? tday!.rev : sum('rev');
  const earn = same ? (comm == null ? 0 : tday!.rev * comm) : sum('earn');
  const amzNotIn = tday?.date && tday.date < L.date ? L.date : null;      // Amazon's report has not reached the account's today yet
  const amzDay = tday?.date && tday.date !== L.date ? tday.date : null;   // Amazon's day ≠ the account's day
  // fresh campaigns only (written by the job's latest pass over this account)
  const cs = (P.campaigns ?? []).filter(c => c.market === m.market && c.customer_id === m.customer_id);
  const newest = cs.reduce((a, c) => Math.max(a, new Date(c.updated_at).getTime()), 0);
  const campaigns = cs.filter(c => newest - new Date(c.updated_at).getTime() < 30 * 60e3);
  const ss = (P.bid_strategies ?? []).filter(s => s.market === m.market && s.customer_id === m.customer_id);
  const newestS = ss.reduce((a, s) => Math.max(a, new Date(s.updated_at).getTime()), 0);
  const strategies = ss.filter(s => newestS - new Date(s.updated_at).getTime() < 90 * 60e3);
  // owner 11-28: this market's campaigns in the Global account (fresh rows only, same rule as own campaigns)
  const gIds = (P.global_accounts ?? []).map(a => a.customer_id).filter(id => id !== m.customer_id);
  const gAcc = (P.global_accounts ?? []).find(a => gIds.includes(a.customer_id)) ?? null;
  const gFx = gAcc ? fx(gAcc.currency ?? 'ILS') : null;
  const gAll = (P.campaigns ?? []).filter(c => c.market === m.market && gIds.includes(c.customer_id));
  const gNewest = gAll.reduce((a, c) => Math.max(a, new Date(c.updated_at).getTime()), 0);
  const gCamps = gAll.filter(c => gNewest - new Date(c.updated_at).getTime() < 30 * 60e3);
  const gSeas = (P.geo_seasonality ?? []).find(s => s.market === m.market && gIds.includes(s.customer_id)) ?? null;
  // owner 12-21: Global rows come re-counted into THIS market's day (on_market_day) -> pair them with the market's today;
  // a row still on the Global account's day (no hours yet) is paired with the Global account's today, as before
  const gToday = gAcc ? localNow(gAcc.time_zone ?? IL).date : null;
  const gTodayRows = (P.campaign_daily ?? []).filter(c => gIds.includes(c.customer_id) && c.market === m.market
    && c.local_date === (c.on_market_day ? L.date : gToday));
  const gSpend = gTodayRows.reduce((a, c) => a + num(c.cost, 0), 0);
  const gClicks = gTodayRows.reduce((a, c) => a + num(c.clicks, 0), 0), gConv = gTodayRows.reduce((a, c) => a + num(c.conv, 0), 0);
  const gSpendIls = gAcc && gFx != null ? gSpend * gFx : null;
  const hasG = !!gAcc && (gCamps.length > 0 || gSpend > 0);
  const ahead = S('budget_ahead_pts', 0.2);
  const rank = used != null && used >= 1 ? 0.5 : used != null && normBy != null && used - normBy > ahead ? 2 : { stuck: 0, watch: 1, flowing: 3, waking: 4, asleep: 5 }[st];
  return {
    m, L, hours, hasAcct, spend, budget, used, normBy, ahead, v60, o60, n60, c60, st, fxA, toAcct, rank,
    // today, account day: site (our click log, ad visits only) is the main number; Google Ads' own stats beside it
    clicks: hasAcct ? sum('clicks') : null, conv: hasAcct ? sum('conv') : null,
    cpc: hasAcct ? ratio(spend, sum('clicks')) : null, cpoSite: hasAcct ? ratio(spend, sum('outs')) : null,
    cpoAds: hasAcct ? ratio(spend, sum('conv')) : null, crSite: ratio(sum('outs'), sum('vis')), crAds: hasAcct ? ratio(sum('conv'), sum('clicks')) : null,
    vis: sum('vis'), outs: sum('outs'), items, rev, earn, earnAcct: hasAcct && comm != null ? toAcct(earn) : null,
    earnIls: fxA == null || comm == null ? null : earn * fxA, revIls: fxA == null ? null : rev * fxA, commUnset: comm == null, amzDay, amzNotIn, tday, comm, fxAcc,
    spendIls: spend == null || fxAcc == null ? null : spend * fxAcc, budgetIls: budget == null || fxAcc == null ? null : budget * fxAcc,
    amzNote: typeof (m.overrides as Json | null)?.amazon_note === 'string' ? String((m.overrides as Json).amazon_note) : null,
    net: hasAcct && comm != null && spend != null && toAcct(earn) != null ? (toAcct(earn) as number) - spend : null,
    normT: Math.round(hours.slice(0, L.h).reduce((a, x) => a + x.norm, 0) + hours[L.h].norm * L.m / 60),
    amzStale: readAge == null || readAge > lagH, readAge, lagH, status, campaigns, strategies,
    act: P.comm_actual.find(c => c.program === m.amazon_program)?.rate ?? null,
    mtd: P.amazon_mtd?.find(a => a.market === m.market) ?? null,
    judgeCo: S('watch_clickout', 0.2), stuckRatio: S('stuck_ratio', 0.5), stuckMin: S('stuck_min_normal', 2),
    gIds, gAcc, gFx, gCamps, gSeas, gSpendIls, gClicks, gConv, hasG,
  };
}
type D = ReturnType<typeof derive>;
const barColor = (x: D) => (x.used == null ? '#3b82f6' : x.used >= 1 ? '#f87171' : x.normBy != null && x.used - x.normBy > x.ahead ? '#fbbf24' : '#3b82f6');

function Bar({ x, big }: { x: D; big?: boolean }) {
  if (x.used == null) return null;
  return (
    <div className={`relative rounded-full bg-[#2a3657] ${big ? 'h-3' : 'h-2'}`} role="img" aria-label={`Budget ${pct(x.used)} used, normally ${pct(x.normBy)} by now`}>
      <i className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.min(x.used, 1) * 100}%`, background: barColor(x) }} />
      {x.normBy != null && <span className="absolute -top-1 -bottom-1 w-0.5 -ml-px rounded bg-slate-100" style={{ left: `${x.normBy * 100}%` }} />}
    </div>
  );
}
function Pace({ x }: { x: D }) {
  if (!x.n60) return null;
  const max = Math.max(x.v60, x.n60 * 1.6, 1);
  return (
    <div className="relative h-1.5 rounded-full bg-[#2a3657]" aria-hidden>
      <i className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${(x.v60 / max) * 100}%`, background: x.st === 'stuck' ? '#f87171' : '#3b82f6' }} />
      <span className="absolute -top-1 -bottom-1 w-0.5 -ml-px rounded bg-slate-100" style={{ left: `${(x.n60 / max) * 100}%` }} />
    </div>
  );
}
const K = ({ children }: { children: React.ReactNode }) => <span className="text-xs font-semibold uppercase tracking-wide text-[#94a0bd]">{children}</span>;

function why(x: D) {
  if (x.st === 'stuck' && x.used != null && x.used >= 0.9) return <><b>Stuck:</b> {x.v60} visitors in 60 min vs {n1(x.n60)} normal, and <b>{pct(x.used)} of today&apos;s budget is used</b>. The limit looks like the budget.</>;
  if (x.st === 'stuck') return <><b>Stuck:</b> {x.v60} visitors in 60 min vs {n1(x.n60)} normal at this local hour.{x.used != null ? ` Budget ${pct(x.used)} used, so the budget is not the limit.` : ''}</>;
  if (x.st === 'watch') return <><b>Watch quality:</b> visitors at normal pace, only {pct(x.c60)} click out in 60 min.</>;
  if (x.st === 'waking') return <><b>Morning ramp:</b> judged later in the local morning.</>;
  if (x.st === 'asleep') return <><b>Local night:</b> nothing to judge.</>;
  return <><b>Flowing:</b> normal pace for this hour, clickout {pct(x.c60)}. Today so far {n0(x.vis)} visitors vs {n0(x.normT)} normal by now.</>;
}

function Chart({ x }: { x: D }) {
  const W = 720, top = 8, bh = 110, sy = top + bh + 10, sh = 16, L = 30, H = 170;
  const mx = Math.max(1, ...x.hours.map(h => Math.max(h.norm, h.vis ?? 0)));
  const slot = (W - L - 6) / 24, bw = slot * 0.62, Y = (v: number) => top + bh - (v / mx) * bh;
  const step = mx > 10 ? Math.ceil(mx / 3 / 5) * 5 : Math.max(1, Math.ceil(mx / 3));
  const grid: number[] = []; for (let v = step; v <= mx; v += step) grid.push(v);
  return (
    <svg className="block w-full h-auto" viewBox={`0 0 ${W} ${H + 20}`} role="img" aria-label="Ad visitors per local hour vs normal, with clickout rate">
      <line x1={L} x2={W - 6} y1={top + bh} y2={top + bh} stroke="#33416a" />
      {grid.map(v => <g key={v}><line x1={L} x2={W - 6} y1={Y(v)} y2={Y(v)} stroke="#24304d" /><text x={L - 6} y={Y(v) + 4} textAnchor="end" fontSize="12" fill="#94a0bd">{v}</text></g>)}
      {x.hours.map(h => {
        const cx = L + h.h * slot + slot / 2;
        const low = !h.now && h.vis != null && h.norm >= x.stuckMin && h.vis < x.stuckRatio * h.norm;
        const c = h.vis ? (h.outs ?? 0) / h.vis : null;
        const col = c == null ? '#24304d' : c < x.judgeCo ? '#f87171' : c < 0.35 ? '#fbbf24' : '#34d399';
        return (
          <g key={h.h}>
            {h.now && <rect x={L + h.h * slot} y={top} width={slot} height={sy + sh - top} fill="rgba(250,204,21,.08)" />}
            {h.vis != null && <rect x={cx - bw / 2} y={Y(h.vis)} width={bw} height={top + bh - Y(h.vis)} rx="2" fill={low ? '#f87171' : '#3b82f6'} opacity={h.now ? 0.6 : 0.92} />}
            <line x1={cx - slot / 2 + 2} x2={cx + slot / 2 - 2} y1={Y(h.norm)} y2={Y(h.norm)} stroke="#e8edf7" strokeWidth="1.5" strokeDasharray="3 2" />
            <rect x={L + h.h * slot + 1} y={sy} width={slot - 2} height={sh} rx="3" fill={col} opacity={c == null ? 1 : 0.9} />
            {h.h % 3 === 0 && <text x={cx} y={sy + sh + 15} textAnchor="middle" fontSize="12" fill="#c3cbe0">{pad(h.h)}</text>}
          </g>
        );
      })}
      <text x={L - 6} y={sy + 12} textAnchor="end" fontSize="11" fill="#94a0bd">CO</text>
    </svg>
  );
}

// owner 12-24: the occasion in the top bar = ONE Supabase row, pulse_settings.panel_events = [{ "name", "from", "to" }] (dates
// incl., Israel day). Shown from panel_event_lead_days (default 14) before `from` until `to`, then it goes away by itself. No row = nothing.
function eventLabels(v: unknown, today: string, lead: number): string[] {
  const D = /^\d{4}-\d{2}-\d{2}$/, days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  return (Array.isArray(v) ? v as { name?: unknown; from?: unknown; to?: unknown }[] : [])
    .map(e => ({ name: String(e?.name ?? '').trim(), from: String(e?.from ?? ''), to: String(e?.to ?? e?.from ?? '') }))
    .filter(e => e.name && D.test(e.from) && D.test(e.to) && e.from <= e.to && today <= e.to && days(today, e.from) <= lead)
    .sort((a, b) => (a.from < b.from ? -1 : 1)).slice(0, 2)
    .map(e => { const n = days(today, e.from), l = days(today, e.to);
      return n > 0 ? `${e.name} in ${n} day${n > 1 ? 's' : ''}` : l === 0 ? `${e.name} · last day` : `${e.name} · ${l} day${l > 1 ? 's' : ''} left`; });
}
// one market's numbers for the chosen period. Today = the live derive(); the rest = range data (account days).
// Board money is in ₪ for every market (owner 11-21 "normalize to ILS"); per-click ratios stay in the account currency.
interface PV { per: Per; from: string; to: string; ready: boolean; spend: number | null; spendIls: number | null; budgetIls: number | null;
  used: number | null; normBy: number | null; vis: number; outs: number; clicks: number | null; conv: number | null; items: number; rev: number;
  earnIls: number | null; netIls: number | null; cpc: number | null; cpoSite: number | null; cpoAds: number | null; crSite: number | null;
  crAds: number | null; notIn: string | null; nDays: number;
  ownIls: number | null; gIls: number | null;
  spcIls: number | null; sv: SpcView | null }   // owner 12-25: SPC income, its own number; never inside earnIls (commission)   // owner 11-28: spendIls = own account + this geo's Global campaigns
type RowSrc = Day & { market: string; local_hour?: number };
const addG = (own: number | null, g: number | null) => (own == null && g == null ? null : (own ?? 0) + (g ?? 0));
// owner 12-24: per-click numbers of a market = main account + its Global campaigns, the same scope as spend and site clickouts
const perClick = (x: D, spendIls: number | null, clicks: number | null, conv: number | null, outs: number) => {
  const fx = x.hasAcct ? x.fxAcc : x.gFx, sp_ = spendIls == null || !fx ? null : spendIls / fx;
  return { cpc: ratio(sp_, clicks), cpoSite: ratio(sp_, outs), cpoAds: ratio(sp_, conv), crAds: ratio(conv, clicks) };
};
function pview(x: D, per: Per, R: Range | null, SP?: SpcData | null): PV {
  const from = perFrom(x.L.date, per), to = perTo(x.L.date, per);
  const nDays = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
  if (per === 'today') {
    const gIls = x.hasG ? x.gSpendIls : null, spendIls = addG(x.spendIls, gIls);
    return { per, from, to, ready: true, spend: x.spend, spendIls, budgetIls: x.budgetIls, used: x.used, normBy: x.normBy,
      vis: x.vis, outs: x.outs, clicks: x.clicks, conv: x.conv, items: x.items, rev: x.rev, earnIls: x.earnIls,
      netIls: x.earnIls != null && spendIls != null ? x.earnIls - spendIls : null,
      ...perClick(x, spendIls, addG(x.clicks, x.hasG ? x.gClicks : null), addG(x.conv, x.hasG ? x.gConv : null), x.outs), crSite: x.crSite, notIn: x.amzNotIn, nDays, ownIls: x.spendIls, gIls, spcIls: null, sv: null };
  }
  // Global campaigns: their account day (Global's clock) inside the market's from…to
  const gRows = !R || !x.hasG ? [] : R.campaign_daily.filter(c => x.gIds.includes(c.customer_id) && c.market === x.m.market && c.local_date >= from && c.local_date <= to);
  const gIls = !x.hasG || x.gFx == null ? null : gRows.reduce((a, c) => a + num(c.cost, 0), 0) * x.gFx;
  const rows: RowSrc[] = !R ? [] : per === 'yday' ? (R.yesterday as RowSrc[]).filter(r => r.market === x.m.market)
    : R.days.filter(r => r.market === x.m.market && r.local_date >= from && r.local_date <= to);
  const s = (k: keyof Day) => rows.reduce((a, r) => a + num((r as unknown as Json)[k], 0), 0);
  const earn = rows.reduce((a, r) => a + (r.amz_earnings != null ? num(r.amz_earnings, 0) : x.comm == null ? 0 : num(r.amz_revenue, 0) * x.comm), 0);
  const spend = x.hasAcct ? s('gads_cost') : null, clicks = x.hasAcct ? s('gads_clicks') : null, conv = x.hasAcct ? s('gads_conv') : null;
  const vis = s('visitors'), outs = s('clickouts');
  const ownIls = spend == null || x.fxAcc == null ? null : spend * x.fxAcc;
  const spendIls = addG(ownIls, gIls);
  const earnIls = x.fxA == null || x.comm == null ? null : earn * x.fxA;
  // SPC has no hours and arrives 1-2 days late: only from Yesterday back. Net = commission + SPC - spend.
  const sv = spcView(SP, x.m.market, from, to), spcIls = !sv || sv.notIn || x.fxA == null ? null : sv.amount * x.fxA;
  return { per, from, to, ready: !!R, spend, spendIls, budgetIls: null, used: null, normBy: null, vis, outs, clicks, conv,
    items: s('amz_items'), rev: s('amz_revenue'), earnIls, netIls: earnIls != null && spendIls != null ? earnIls + (spcIls ?? 0) - spendIls : null, spcIls, sv,
    ...perClick(x, spendIls, addG(clicks, x.hasG ? gRows.reduce((a, c) => a + num(c.clicks, 0), 0) : null), addG(conv, x.hasG ? gRows.reduce((a, c) => a + num(c.conv, 0), 0) : null), outs),
    crSite: ratio(outs, vis),
    notIn: x.tday?.date && x.tday.date < to ? to : null, nDays, ownIls, gIls };
}
const ils = (v: number | null | undefined) => (v == null || !isFinite(v) ? '—' : (v < 0 ? '−' : '') + '₪' + n0(Math.abs(v)));
const ilsS = (v: number | null | undefined) => (v == null || !isFinite(v) ? '—' : (v >= 0 ? '+' : '−') + '₪' + n0(Math.abs(v)));
const netCls = (v: number | null | undefined) => (v == null ? 'text-white' : v >= 0 ? 'text-emerald-400' : 'text-red-400');
const BOARD_DAY = 'lg:grid-cols-[minmax(150px,1.25fr)_112px_1.25fr_1.25fr_.85fr_1fr_.7fr_1.15fr_24px]';
const BOARD_SPC = 'lg:grid-cols-[minmax(150px,1.2fr)_106px_1.1fr_1.2fr_.8fr_.95fr_.85fr_.65fr_1.15fr_24px]';   // + SPC (not on Today)

// one confirm request. key = the stepper key to reset after a successful queue.
interface Ask { x: D; kind: OrderKind; from: number; to: number; targetId?: string; name?: string; unit: 'pts' | 'money' | 'roas';
  title: string; moves?: string[]; key: string;
  // owner 11-28: a change in the Global account (this geo's campaigns only); absent = the market's own account
  g?: { cid: string; cur: string | null; camps: string[] } }

export default function MarketsTab({ adminKey }: { adminKey: string }) {
  const [P, setP] = useState<Pulse | null>(null);
  const [R, setR] = useState<Range | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [V, setV] = useState({ reg: 'all', prob: true, sleep: false, only: null as string | null, open: null as string | null, dt: 'today' });
  const [per, setPer] = useState<Per>('today');   // owner 11-21: a reload always opens on Today (not saved)
  const [steps, setSteps] = useState<Record<string, number>>({});     // stepper values: `${market}:${kind}:${id}`
  const [sel, setSel] = useState<Record<string, string | null>>({});  // open campaign (c:<id>) or strategy (s:<id>) per market
  const [ask, setAsk] = useState<Ask | null>(null);
  const [toast, setToast] = useState('');
  const toastT = useRef<ReturnType<typeof setTimeout>>();
  const rootRef = useRef<HTMLDivElement>(null), barRef = useRef<HTMLDivElement>(null);
  const hdr = useMemo(() => ({ 'x-admin-key': adminKey }), [adminKey]);

  useEffect(() => { try {
    const s = JSON.parse(localStorage.getItem('mp_view') || '{}');
    setV(v => ({ ...v, ...s, dt: s.dt === 'camps' ? 'camps' : 'today', only: typeof s.only === 'string' ? s.only : null }));
  } catch { /* storage off */ } }, []);
  const saveV = (n: typeof V) => { setV(n); try { localStorage.setItem('mp_view', JSON.stringify(n)); } catch { /* storage off */ } };
  const say = (t: string) => { setToast(t); clearTimeout(toastT.current); toastT.current = setTimeout(() => setToast(''), 4000); };

  // the table header sticks right under the sticky filter bar (owner 11-21: header must not scroll away)
  useEffect(() => {
    const b = barRef.current, r = rootRef.current;
    if (!b || !r || typeof ResizeObserver === 'undefined') return;
    // owner 12-24: the site's own header is sticky too and covered the date row -> the bar sticks right below it
    const hd = document.querySelector('header');
    const put = () => {
      const h = hd && ['sticky', 'fixed'].includes(getComputedStyle(hd).position) ? hd.offsetHeight : 0;
      r.style.setProperty('--mp-hdr', `${h}px`); r.style.setProperty('--mp-top', `${h + b.offsetHeight}px`);
    };
    const o = new ResizeObserver(put);
    o.observe(b); if (hd) o.observe(hd); return () => o.disconnect();
  }, [P]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/markets', { headers: hdr, cache: 'no-store' });
      if (!res.ok) { setErr(res.status === 401 ? 'Wrong password' : `Load failed (${res.status})`); setLoading(false); return; }
      const j: Pulse = await res.json();
      setP(j); setErr(''); setOrders(j.orders ?? []);
    } catch { setErr('Load failed'); }
    setLoading(false);
  }, [hdr]);
  const [rErr, setRErr] = useState('');
  const loadR = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/markets?range=31', { headers: hdr, cache: 'no-store' });
      if (!res.ok) { setRErr(`Past days not available yet (${res.status})`); return; }
      setR(await res.json()); setRErr('');
    } catch { setRErr('Past days: load failed'); }
  }, [hdr]);
  // per-campaign Amazon orders, one read per period (from|to); the route caches 15 min
  const [CO, setCO] = useState<Record<string, COState>>({});
  const coBusy = useRef(new Set<string>());
  const coLast = useRef<{ from: string; to: string; at: number } | null>(null);
  const needCo = useCallback((from: string, to: string) => {
    const k = `${from}|${to}`;
    if (coLast.current?.from !== from || coLast.current.to !== to) coLast.current = { from, to, at: Date.now() };
    if (coBusy.current.has(k)) return;
    coBusy.current.add(k);
    setCO(s => ({ ...s, [k]: 'loading' }));
    fetch(`/api/admin/markets/campaign-orders?from=${from}&to=${to}`, { headers: hdr, cache: 'no-store' })
      .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((j: CampOrders) => setCO(s => ({ ...s, [k]: j })))
      .catch(() => { setCO(s => ({ ...s, [k]: 'error' })); coBusy.current.delete(k); });
  }, [hdr]);
  // owner 12-30 (new campaign orders every hour): read the period on screen again while the tab stays open, without a loading blink
  const againCo = useCallback(() => {
    const l = coLast.current;
    if (!l || Date.now() - l.at < 4 * 60e3 || Date.now() - Date.parse(l.to) > 3 * 864e5) return;
    l.at = Date.now();
    fetch(`/api/admin/markets/campaign-orders?from=${l.from}&to=${l.to}`, { headers: hdr, cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null)).then((j: CampOrders | null) => { if (j) setCO(s => ({ ...s, [`${l.from}|${l.to}`]: j })); })
      .catch(() => { /* keep the last numbers */ });
  }, [hdr]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (per !== 'today' && !R) loadR(); }, [per, R, loadR]);
  const refreshSec = P ? Math.max(60, num(P.settings.panel_refresh_sec, 300)) : 300;
  useEffect(() => { const t = setInterval(() => { load(); if (per !== 'today') loadR(); againCo(); }, refreshSec * 1000); return () => clearInterval(t); }, [load, loadR, refreshSec, per, againCo]);

  // while an order is open, poll its status every 4 s (light read), then refresh the panel once
  const pending = orders.some(o => o.status === 'queued' || o.status === 'running');
  useEffect(() => {
    if (!pending) return;
    let n = 0;
    const t = setInterval(async () => {
      n++;
      try {
        const r = await fetch('/api/admin/markets/orders', { headers: hdr, cache: 'no-store' });
        if (r.ok) {
          const list: Order[] = await r.json();
          setOrders(prev => {
            for (const o of list) {
              const p = prev.find(q => q.id === o.id);
              if (p && (p.status === 'queued' || p.status === 'running') && o.status !== p.status && o.status !== 'running') {
                say(o.status === 'done' ? `✓ ${o.market} — done, read back from Google Ads` : `✗ ${o.market} — not applied: see the orders box`);
                if (o.status === 'done' || o.status === 'failed') setTimeout(() => load(), 500);   // 12-29: also after a refused order, the job wrote the live value back
              }
            }
            return list;
          });
        }
      } catch { /* next tick */ }
      if (n > 60) clearInterval(t);
    }, 4000);
    return () => clearInterval(t);
  }, [pending, hdr, load]);

  // owner 12-25: SPC income (paid per click), read only when a past period is open
  const [SP, setSP] = useState<SpcData | null>(null);
  useEffect(() => {
    if (per === 'today' || SP) return;
    fetch('/api/admin/markets/spc', { headers: hdr, cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).then((j: SpcData | null) => setSP(j)).catch(() => { /* the panel works without SPC */ });
  }, [per, SP, hdr]);

  const data = useMemo(() => (P ? P.markets.map(m => derive(m, P)) : []), [P]);
  const pvs = useMemo(() => new Map(data.map(x => [x.m.market, pview(x, per, R, SP)])), [data, per, R, SP]);
  if (err && !P) return <p className="text-red-400 text-sm">{err}</p>;
  if (!P) return <p className="text-gray-400 text-sm">Loading markets…</p>;

  const S = (k: string, d: number) => num(P.settings[k], d);
  const inView = (x: D) => (V.only ? x.m.market === V.only : V.reg === 'all' || x.m.region === V.reg);
  const shown = (() => {
    let a = data.filter(x => inView(x) && !(V.sleep && !V.only && x.st === 'asleep'));
    if (V.prob) a = a.slice().sort((p, q) => p.rank - q.rank || (q.spendIls ?? 0) - (p.spendIls ?? 0));
    return a;
  })();
  const lastRun = (P.status ?? []).map(s => s.job_last_run).filter(Boolean).sort().pop() ?? null;
  const errs = (P.status ?? []).filter(s => s.job_last_error);
  const pv = (x: D) => pvs.get(x.m.market) as PV;
  const totSpend = data.reduce((a, x) => a + (pv(x).spendIls ?? 0), 0), totBudget = data.reduce((a, x) => a + (pv(x).budgetIls ?? 0), 0);
  const totEarn = data.reduce((a, x) => a + (pv(x).earnIls ?? 0), 0);
  const totSpc = data.reduce((a, x) => a + (pv(x).spcIls ?? 0), 0), spcOn = per !== 'today' && !!SP, BOARD = spcOn ? BOARD_SPC : BOARD_DAY;
  const stuck = data.filter(x => x.st === 'stuck').map(x => x.m.market), watch = data.filter(x => x.st === 'watch').map(x => x.m.market);
  const noTag = P.untagged_campaigns ?? [];   // owner 12-24: alert when a campaign has no Amazon tag
  const events = eventLabels(P.settings.panel_events, localNow(IL).date, num(P.settings.panel_event_lead_days, 14));
  const regions = ['all', ...Object.keys(REG).filter(r => data.some(x => x.m.region === r))];
  const isToday = per === 'today', waitR = !isToday && !R;
  const pl = PER_LABEL[per].toLowerCase();

  async function confirm() {
    if (!ask) return;
    const a = ask; setAsk(null);
    try {
      const r = await fetch('/api/admin/markets/orders', {
        method: 'POST', headers: { ...hdr, 'content-type': 'application/json' },
        body: JSON.stringify({ market: a.x.m.market, kind: a.kind, target_id: a.targetId ?? null, from_value: a.from, to_value: a.to,
          ...(a.g ? { customer_id: a.g.cid } : {}) }),
      });
      const j = await r.json();
      if (!r.ok) { say(`✗ ${a.x.m.market}: ${j.error ?? 'not queued'}`); return; }
      setOrders(o => [j as Order, ...o]);
      setSteps(s => ({ ...s, [a.key]: 0 }));
      say(`${a.x.m.market}: sent — waiting for the worker`);
    } catch { say(`✗ ${a.x.m.market}: could not reach the server`); }
  }

  const seg = (on: boolean) => `px-2.5 py-1.5 rounded-lg text-[13px] sm:text-sm font-semibold whitespace-nowrap ${on ? 'bg-blue-500/20 text-white ring-1 ring-blue-500' : 'text-[#c3cbe0]'}`;
  return (
    <div ref={rootRef} className={`${inter.className} flex flex-col gap-3 sm:gap-4 text-[15px] leading-normal text-[#e8edf7] [font-feature-settings:'tnum']`}>
      {/* sticky filter bar */}
      <div ref={barRef} className="sticky top-[var(--mp-hdr,0px)] z-30 -mx-4 md:-mx-6 px-4 md:px-6 py-2 sm:py-2.5 bg-[#0b1020]/95 backdrop-blur border-b border-[#24304d] flex flex-wrap gap-2 sm:gap-2.5 items-center">
        <div className="flex gap-0.5 bg-[#121a2e] border border-[#33416a] rounded-xl p-1 overflow-x-auto max-w-full" role="group" aria-label="Period">
          {PERS.map(([k, l]) => <button key={k} type="button" aria-pressed={per === k} onClick={() => setPer(k)} className={seg(per === k)}>{l}</button>)}
        </div>
        <div className="flex gap-0.5 bg-[#121a2e] border border-[#33416a] rounded-xl p-1 overflow-x-auto max-w-full" role="group" aria-label="Region">
          {regions.map(r => (
            <button key={r} type="button" aria-pressed={!V.only && V.reg === r} onClick={() => saveV({ ...V, reg: r, only: null })} className={seg(!V.only && V.reg === r)}>
              {r === 'all' ? 'All' : REG[r].label}
            </button>
          ))}
        </div>
        {/* owner 12-24: row 1 = period, region, clock + refresh · row 2 = markets · row 3 = switches, occasion, job errors */}
        <div className="ml-auto flex items-center gap-2 bg-[#121a2e] border border-[#33416a] rounded-xl p-1 pl-3 text-[13px] sm:text-[15px] text-[#94a0bd] whitespace-nowrap">
          <span>
          Israel <b className="text-[#e8edf7]">{ilTime(new Date().toISOString())}</b> · job <b className={errs.length ? 'text-amber-400' : 'text-[#e8edf7]'}>{agoTxt(ageH(lastRun))}</b></span>
          <button type="button" onClick={() => { load(); if (!isToday) loadR(); }} disabled={loading}
            className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-[13px] sm:text-sm font-semibold disabled:opacity-50">{loading ? '…' : 'Refresh'}</button>
        </div>
        <div className="flex gap-1.5 overflow-x-auto basis-full pb-0.5" role="group" aria-label="Show one market">
          {data.map(x => {
            const one = V.only === x.m.market, on = inView(x);
            return (
              <button key={x.m.market} type="button" aria-pressed={one} title={one ? 'Show all again' : `Show only ${x.m.label}`}
                onClick={() => saveV({ ...V, only: one ? null : x.m.market, open: one ? V.open : x.m.market })}
                className={`flex-none flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-semibold border ${one ? 'border-blue-500 bg-blue-500/20 text-white' : on ? 'border-[#c3cbe0] bg-[#1a2440] text-white' : 'border-[#33416a] bg-[#121a2e] text-[#94a0bd]'}`}>
                <b className="w-2 h-2 rounded-full" style={{ background: ST_DOT[x.st] }} />{x.m.market}
              </button>
            );
          })}
        </div>
        <div className="basis-full hidden sm:flex flex-wrap gap-2 sm:gap-2.5 items-center">
        {([['prob', 'Problems first'], ['sleep', 'Hide asleep']] as const).map(([k, l]) => (
          <button key={k} type="button" aria-pressed={V[k]} onClick={() => saveV({ ...V, [k]: !V[k] })}
            className={`hidden sm:flex items-center gap-2 text-sm rounded-xl px-3 py-1.5 border ${V[k] ? 'border-blue-500 text-white' : 'border-[#33416a] text-[#c3cbe0]'} bg-[#121a2e]`}>
            <i className={`relative w-[30px] h-[18px] rounded-full ${V[k] ? 'bg-blue-500' : 'bg-[#2a3657]'}`}>
              <i className={`absolute top-0.5 w-3.5 h-3.5 rounded-full transition-all ${V[k] ? 'left-[14px] bg-white' : 'left-0.5 bg-[#94a0bd]'}`} />
            </i>{l}
          </button>
        ))}
          <span className="ml-auto text-[13px] text-[#94a0bd]">
            {errs.length > 0 && <span className="text-amber-400">errors {errs.map(e => e.market).join(' ')}</span>}
            {errs.length > 0 && noTag.length > 0 && ' · '}
            {noTag.length > 0 && <a href="#mp-setup" className="font-bold text-amber-400 underline underline-offset-2">⚠ {noTag.length} campaign{noTag.length > 1 ? 's' : ''} without an Amazon tag</a>}
            {(errs.length > 0 || noTag.length > 0) && events.length > 0 && ' · '}
            {events.length > 0 && <b className="text-[#e8edf7]">{events.join(' · ')}</b>}
          </span>
        </div>
      </div>

      {rErr && !isToday && <p className="text-[13px] text-amber-400 m-0">{rErr}. Today works as before.</p>}

      {/* KPIs — one row on every screen (owner 11-21) */}
      <div className="grid grid-cols-4 gap-1.5 sm:gap-3">
        {[
          [`Spend ${pl}`, ils(totSpend), isToday && totBudget ? `${pct(totSpend / totBudget)} of ${ils(totBudget)} budget` : 'all accounts, in ₪', '', 'Spend'],
          [`Commission ${pl} ≈`, `≈${ils(totEarn)}`, data.some(x => x.commUnset)
            ? `Commission % missing: ${data.filter(x => x.commUnset).map(x => x.m.market).join(' ')} (not counted)`
            : spcOn ? `products only · SPC is separate: ${ils(totSpc)}` : "Amazon's own report, all tags · revenue × comm % × FX", 'text-emerald-400', 'Comm ≈'],
          ['Needs a push', stuck.join(' ') || 'none', 'visitors under half of normal', stuck.length ? 'text-red-400' : '', 'Push'],
          ['Watch quality', watch.join(' ') || 'none', "land but don't click out", watch.length ? 'text-amber-400' : '', 'Quality'],
        ].map(([k, v, s, c, short], i) => (
          <div key={i} className="bg-[#121a2e] border border-[#24304d] rounded-xl sm:rounded-2xl px-2 py-1.5 sm:px-4 sm:py-3.5 flex flex-col gap-0.5 sm:gap-1 min-w-0">
            <span className="text-[10px] sm:text-xs font-semibold uppercase tracking-wide text-[#94a0bd] truncate"><span className="sm:hidden">{short}</span><span className="hidden sm:inline">{k}</span></span>
            <span className={`text-[15px] sm:text-[28px] font-extrabold leading-tight text-white truncate ${c}`}>{waitR && i < 2 ? '…' : v}</span>
            <span className="hidden sm:block text-[13px] text-[#94a0bd]">{s}</span>
          </div>
        ))}
      </div>

      {/* board */}
      <div className="bg-[#121a2e] border border-[#24304d] rounded-2xl" role="list">
        <div className={`hidden lg:grid ${BOARD} gap-3.5 items-center px-4 h-10 bg-[#1a2440] border-b border-[#24304d] rounded-t-2xl`}>
          {['Market', 'Status', `Spend ${pl}`, `Amazon ${pl}`, ...(spcOn ? ['SPC'] : []), 'Net ≈', isToday ? 'Visitors 60 min' : 'Visitors', isToday ? 'Clickout' : 'Clickout rate', 'Cost / clickout', ''].map((h, i) => <K key={i}>{h}</K>)}
        </div>
        <div className="lg:hidden grid grid-cols-[minmax(58px,.8fr)_1fr_1fr_1fr] gap-2 px-3 py-1.5 bg-[#1a2440] border-b border-[#24304d] rounded-t-2xl">
          {['Market', 'Spend', 'Comm ≈', 'Net'].map(h => <span key={h} className="text-[11px] font-semibold uppercase tracking-wide text-[#94a0bd]">{h}</span>)}
        </div>
        {!shown.length && <div className="px-4 py-5 text-[#94a0bd]">No market matches the filter. Pick a region or tap a market chip above.</div>}
        {shown.map(x => {
          const open = V.open === x.m.market, ac = x.m.acct_currency, p = pv(x);
          const amzWarn = x.amzNote ? x.amzNote : p.notIn ? `Amazon not in yet for ${dm(p.notIn)}` : isToday && x.amzStale ? 'Amazon read old' : null;
          const sub = 'text-[13px] text-[#94a0bd] whitespace-nowrap truncate';
          return (
            <div key={x.m.market} role="listitem" className="border-t border-[#24304d] first:border-t-0">
              <button type="button" aria-expanded={open} onClick={() => saveV({ ...V, open: open ? null : x.m.market })}
                className={`w-full text-left hover:bg-white/[.025] ${open ? 'bg-[#1a2440]' : ''}`}>
                {/* phone: ONE line per market (owner 11-21) */}
                <div className="lg:hidden grid grid-cols-[minmax(58px,.8fr)_1fr_1fr_1fr] gap-2 items-center px-3 py-2">
                  {/* market code + its local clock under it (owner 11-29: phone showed no market time) */}
                  <span className="flex items-center gap-1.5"><b className="w-2 h-2 rounded-full flex-none" style={{ background: ST_DOT[x.st] }} /><span className="flex flex-col leading-none"><span className="text-[16px] font-extrabold text-white">{x.m.market}</span><span className="text-[11px] font-semibold text-[#94a0bd] mt-0.5 tabular-nums" title={`${x.m.label} local time`}>{pad(x.L.h)}:{pad(x.L.m)}</span></span></span>
                  <span className="text-[15px] font-bold text-white whitespace-nowrap">{x.hasAcct || x.hasG ? (waitR ? '…' : <>{ils(p.spendIls)}{p.gIls ? <small className="ml-1 text-[11px] font-semibold text-violet-300">G{n0(p.gIls)}</small> : null}</>) : '—'}</span>
                  <span className={`text-[15px] font-bold whitespace-nowrap ${x.commUnset || (amzWarn && p.notIn) ? 'text-amber-400' : 'text-emerald-400'}`}>{waitR ? '…' : x.commUnset ? '% missing' : p.earnIls == null ? '—' : '≈' + ils(p.earnIls)}{!waitR && p.spcIls != null && <small className="block text-[11px] font-semibold text-cyan-300">SPC {ils(p.spcIls)}</small>}</span>
                  <span className={`text-[15px] font-bold whitespace-nowrap ${netCls(p.netIls)}`}>{waitR ? '…' : ilsS(p.netIls)}</span>
                </div>
                {/* phone, 2nd line (owner 11-28): visitors like the desktop column — Today: last 60 min vs normal + pace bar */}
                <div className="lg:hidden flex items-center gap-2 px-3 pb-2 -mt-1 text-[13px] text-[#94a0bd] min-w-0">
                  {isToday ? <>
                    <span className="whitespace-nowrap">60 min <b className="text-[14px] text-white">{x.v60}</b> visitors / {n1(x.n60)} normal</span>
                    <span className="flex-1 min-w-[32px]"><Pace x={x} /></span>
                    <span className="whitespace-nowrap">CO <b className={`text-[14px] ${x.c60 != null && x.c60 < x.judgeCo && x.v60 >= 3 ? 'text-red-400' : 'text-white'}`}>{pct(x.c60)}</b></span>
                  </> : <span className="truncate">{waitR ? '…' : <><b className="text-[14px] text-white">{n0(p.vis)}</b> visitors · {n0(p.outs)} clickouts · rate <b className="text-[14px] text-white">{pct(p.crSite)}</b></>}</span>}
                </div>
                {/* desktop */}
                <div className={`hidden lg:grid ${BOARD} gap-x-3.5 items-center px-4 py-2 min-h-[66px]`}>
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-xl font-extrabold text-white w-[42px] flex-none">{x.m.market}</span>
                    <span className="flex flex-col min-w-0"><span className="text-sm font-semibold truncate">{x.m.label}</span><span className="text-[13px] text-[#94a0bd]">{pad(x.L.h)}:{pad(x.L.m)} local</span></span>
                  </div>
                  <span className={`justify-self-start text-[13px] font-bold px-3 py-0.5 rounded-full whitespace-nowrap ${ST_CLS[x.st]}`}>{ST_LABEL[x.st]}</span>
                  {/* Spend: the money big, budget % small (owner 11-21) */}
                  <div className="flex flex-col gap-1 min-w-0">
                    {!x.hasAcct && !x.hasG ? <span className="text-[13px] text-[#94a0bd] border border-dashed border-[#33416a] rounded-lg px-2 py-0.5 self-start whitespace-nowrap">no own Google Ads account</span>
                      : waitR ? <span className={sub}>loading…</span> : <>
                        <span className="text-[19px] font-extrabold text-white whitespace-nowrap leading-tight" title={ac !== 'ILS' ? `${money(ac, p.spend)} in the account currency` : undefined}>{ils(p.spendIls)}
                          {p.gIls ? <small className="ml-1.5 text-[12px] font-semibold text-violet-300" title="of which: this geo's campaigns in the Global account">G {ils(p.gIls)}</small> : null}</span>
                        {!x.hasAcct ? <span className={sub}>Global account only</span>
                        : isToday ? <><span className={sub} title={`normal by now ${pct(x.normBy)} (the white mark on the bar)`}>{pct(x.used)} of {ils(x.budgetIls)} · norm {pct(x.normBy)}</span><Bar x={x} /></>
                          : <span className={sub}>{p.nDays > 1 ? `≈${ils((p.spendIls ?? 0) / p.nDays)} a day` : dm(p.from)}</span>}
                      </>}
                  </div>
                  {/* Amazon: commission first and bold; items + revenue + assumption small (owner 11-21) */}
                  <div className="flex flex-col gap-0.5 min-w-0">
                    {waitR ? <span className={sub}>loading…</span> : <>
                      {x.commUnset ? <span className="text-[15px] font-extrabold text-amber-400 whitespace-nowrap leading-tight" title={`No commission % on the ${x.m.market} market row (pulse_markets.comm_rate)`}>Commission % missing</span>
                        : <span className="text-[19px] font-extrabold text-emerald-400 whitespace-nowrap leading-tight">{p.earnIls == null ? '—' : '≈' + ils(p.earnIls)}</span>}
                      <span className={sub}>{n0(p.items)} items · {money(x.m.currency, p.rev)}</span>
                      {amzWarn ? <span className="text-[12px] font-semibold text-amber-400 truncate">{amzWarn}</span>
                        : <span className="text-[12px] text-[#7d89a8] truncate">× {x.comm != null ? (x.comm * 100).toFixed(1) + '%' : '?'} × FX</span>}
                    </>}
                  </div>
                  {spcOn && <div className="flex flex-col gap-0.5 min-w-0" title="Amazon pays SPC per click. It is its own earning program and is not inside the commission.">
                    <span className={`text-[19px] font-extrabold leading-tight whitespace-nowrap ${p.spcIls != null ? 'text-cyan-300' : 'text-[#94a0bd]'}`}>{p.spcIls == null ? '—' : ils(p.spcIls)}</span>
                    <span className={sub}>{!p.sv ? 'not read' : p.sv.notIn ? 'not in yet' : `${money(x.m.currency, p.sv.amount)}`}</span></div>}
                  <div className="flex flex-col gap-0.5 min-w-0"><span className={`text-[19px] font-extrabold leading-tight ${netCls(p.netIls)}`}>{waitR ? '…' : ilsS(p.netIls)}</span>
                    <span className={sub}>{p.spcIls == null ? 'comm − spend' : 'comm + SPC − spend'}</span>
                    {p.spcIls != null && p.netIls != null && <span className="text-[12px] text-[#7d89a8] whitespace-nowrap">without SPC {ilsS(p.netIls - p.spcIls)}</span>}</div>
                  <div className="flex flex-col gap-1 min-w-0">
                    {isToday ? <><span className="text-[17px] font-bold text-white whitespace-nowrap">{x.v60} <small className="text-[13px] font-medium text-[#94a0bd]">/ {n1(x.n60)} normal</small></span><Pace x={x} /></>
                      : <><span className="text-[17px] font-bold text-white">{waitR ? '…' : n0(p.vis)}</span><span className={sub}>{n0(p.outs)} clickouts</span></>}
                  </div>
                  <div className="flex flex-col gap-1 min-w-0">
                    {isToday ? <><span className={`text-[17px] font-bold whitespace-nowrap ${x.c60 != null && x.c60 < x.judgeCo && x.v60 >= 3 ? 'text-red-400' : 'text-white'}`}>{pct(x.c60)}</span><span className={sub}>60 min</span></>
                      : <><span className="text-[17px] font-bold text-white">{waitR ? '…' : pct(p.crSite)}</span><span className={sub}>site</span></>}
                  </div>
                  <div className="flex flex-col gap-0.5 min-w-0">
                    {x.hasAcct && !waitR ? <>
                      <span className="text-[17px] font-bold text-white whitespace-nowrap" title="site: spend ÷ site clickouts (ad visits)">{cur2(ac, p.cpoSite)} <small className="text-[13px] font-medium text-[#94a0bd]">site</small></span>
                      <span className={sub}>Ads {cur2(ac, p.cpoAds)} · CPC {cur2(ac, p.cpc)}</span>
                      <span className={sub}>rate {pct(p.crSite)} · Ads {pct(p.crAds)}</span></>
                      : <span className="text-[13px] text-[#94a0bd]">—</span>}
                  </div>
                  <span className={`text-lg transition-transform ${open ? 'rotate-90 text-white' : 'text-[#94a0bd]'}`} aria-hidden>›</span>
                </div>
              </button>
              {open && <Detail x={x} p={p} per={per} R={R} P={P}
                orders={orders.filter(o => o.market === x.m.market)} dt={V.dt === 'camps' ? 'camps' : 'today'} setDt={t => saveV({ ...V, dt: t })}
                steps={steps} setStep={(k, v) => setSteps(s => ({ ...s, [k]: v }))}
                sel={sel[x.m.market] ?? null} setSel={v => setSel(s => ({ ...s, [x.m.market]: v }))} onAsk={setAsk} S={S}
                co={CO[`${p.from}|${p.to}`]} needCo={needCo} hdr={hdr} />}
            </div>
          );
        })}
      </div>

      <div id="mp-setup" className="-mt-4 scroll-mt-60" aria-hidden />
      {P.untagged_campaigns === null && <p className="text-[13px] text-amber-400 m-0">Campaign tags could not be checked right now.</p>}
      {noTag.length > 0 && (
        <div className="text-[14px] text-[#c3cbe0] border border-amber-400 rounded-xl px-3 py-2.5 bg-amber-950/20">
          <b className="text-amber-400">Campaigns without an Amazon tag ({noTag.length}):</b> their orders stay on the shared tags, so their commission is not exact.
          <ul className="m-0 mt-1.5 pl-0 list-none flex flex-col gap-1">
            {noTag.map(c => (
              <li key={c.campaign_id}><b className="text-white">{c.market}</b> · {c.name ?? c.campaign_id}{(P.global_accounts ?? []).some(g => g.customer_id === c.customer_id) ? ' (Global)' : ''}
                {c.tag ? <> · tag to create: <code className="select-all rounded bg-white/10 px-1.5 text-[13px] text-white">{c.tag}</code></> : <> · campaign {c.campaign_id}</>}</li>))}
          </ul>
        </div>
      )}
      {P.unmatched_accounts.length > 0 && (
        <div className="text-[14px] text-[#c3cbe0] border border-dashed border-amber-400 rounded-xl px-3 py-2 bg-amber-950/20">
          <b className="text-amber-400">Setup check:</b> Google Ads account(s) with no market row: {P.unmatched_accounts.map(a => `${a.account_name ?? a.customer_id} (${a.customer_id})`).join(', ')}.
          A pulse_markets row whose name token matches (or a pinned gads_customer_id) links it on the next run.
        </div>
      )}

      {/* alerts */}
      <section className="bg-[#121a2e] border border-[#24304d] rounded-2xl px-4 py-3.5 grid lg:grid-cols-2 gap-3.5" aria-label="Telegram alerts">
        <div>
          <h3 className="m-0 mb-1.5 text-[15px] font-bold text-white">Telegram alerts · rules <span className={`ml-1 text-xs ${P.settings.alerts_enabled === true ? 'text-emerald-400' : 'text-amber-400'}`}>{P.settings.alerts_enabled === true ? 'ON' : 'OFF'}</span></h3>
          <div className="flex flex-col gap-1.5 text-sm">
            {[
              `Stuck: visitors under ${pct(S('alert_stuck_ratio', 0.5))} of normal for ${S('alert_stuck_minutes', 30)} min`,
              `Surge: visitors over ${pct(S('alert_surge_ratio', 1.5))} of normal (strong ${pct(S('alert_surge_strong', 2))}), when normal ≥ ${S('alert_surge_min_normal', 3)}`,
              `Budget: ${pct(S('alert_budget_used', 0.9))} used before ${pad(S('alert_budget_before_h', 18))}:00 local, or spend over budget`,
              `Same market + rule at most once per ${S('alert_cooldown_min', 60)} min · quiet ${String(P.settings.alert_quiet_il ?? '00-07')} Israel`,
            ].map(t => <div key={t} className="bg-[#1a2440] rounded-lg px-2.5 py-1.5">{t}</div>)}
          </div>
          <p className="text-[13px] text-[#94a0bd] mt-1.5">Every number is a row in pulse_settings (per market via overrides), so the limits grow with the markets.</p>
        </div>
        <div>
          <h3 className="m-0 mb-1.5 text-[15px] font-bold text-white">Last alerts (24 h)</h3>
          <div className="flex flex-col gap-1.5 text-sm">
            {(P.alerts ?? []).slice(0, 6).map((a, i) => <div key={i} className="bg-[#1a2440] rounded-lg px-2.5 py-1.5"><b>{ilTime(a.sent_at)}</b> · {a.message}</div>)}
            {!(P.alerts ?? []).length && <span className="text-[13px] text-[#94a0bd]">None.</span>}
          </div>
        </div>
      </section>

      <p className="text-[13px] text-[#94a0bd] leading-relaxed">
        Rows = pulse_markets with active = true; a market without its own Google Ads account shows site + Amazon until an account with its code appears.
        Days and hours = each Google Ads account&apos;s clock. Board money is in ₪ (spend × FX of the account currency; commission ≈ Amazon revenue × commission % × FX); per-click numbers stay in the account currency, like Google Ads.
        Amazon is paired with the same day as the spend: a late order goes to Amazon&apos;s own day. Orders: your click + confirm is the GO for that one change; the worker re-checks it, writes it and reads it back.
      </p>

      {ask && <Confirm a={ask} onNo={() => setAsk(null)} onYes={confirm} />}
      {toast && <div role="status" aria-live="polite" className="fixed left-1/2 -translate-x-1/2 bottom-5 z-50 bg-[#22304f] border border-[#33416a] rounded-xl px-4 py-2.5 text-[15px] font-semibold max-w-[calc(100%-32px)]">{toast}</div>}
    </div>
  );
}

const fmtVal = (a: { unit: Ask['unit'] }, ac: string | null, v: number) =>
  a.unit === 'pts' ? sp((v - 1) * 100) : a.unit === 'roas' ? roasTxt(v) : cur2(ac, v);

function Confirm({ a, onNo, onYes }: { a: Ask; onNo: () => void; onYes: () => void }) {
  const ac = a.g ? a.g.cur : a.x.m.acct_currency;
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onNo(); }; document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); }, [onNo]);
  const dd = 'm-0', dt = 'text-[#94a0bd]';
  const when = a.kind === 'budget' ? 'from now, today and the next days, until changed again'
    : a.kind === 'seasonality' ? 'now' : 'now; Google Ads bids toward it from the next auctions';
  return (
    <div className="fixed inset-0 z-40 bg-[#03060f]/70 flex items-center justify-center p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="mp-c" className="bg-[#121a2e] border border-[#33416a] rounded-2xl max-w-[440px] w-full p-5 flex flex-col gap-3.5 shadow-2xl">
        <h3 id="mp-c" className="m-0 text-lg font-bold text-white">{a.x.m.market} · {a.title}</h3>
        <div className="flex items-center gap-3 text-[26px] font-extrabold text-white">
          {a.kind === 'budget' ? money(ac, a.from) : fmtVal(a, ac, a.from)} <span className="text-xl text-[#94a0bd]">→</span> {a.kind === 'budget' ? money(ac, a.to) : fmtVal(a, ac, a.to)}
        </div>
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          {a.kind === 'seasonality' && a.g
            ? <><dt className={dt}>What</dt><dd className={dd}>the {a.x.m.market} seasonality in the Global account: it covers only its <b>{a.g.camps.length} {a.x.m.market} campaign{a.g.camps.length > 1 ? 's' : ''}</b> ({a.g.camps.join(' · ')}). Other geos are not touched.</dd></>
            : a.kind === 'seasonality'
            ? <><dt className={dt}>What</dt><dd className={dd}>the account&apos;s one active seasonality adjustment; nothing is created or deleted</dd></>
            : a.moves ? <><dt className={dt}>Strategy</dt><dd className={dd}>{a.name}</dd><dt className={dt}>Moves</dt><dd className={dd}><b>{a.moves.length} campaign{a.moves.length > 1 ? 's' : ''}</b>: {a.moves.join(' · ')}</dd></>
            : <><dt className={dt}>Campaign</dt><dd className={dd}>{a.name} (only this one)</dd></>}
          <dt className={dt}>Account</dt><dd className={dd}>{a.g ? `${a.g.cid} · Global account (${a.x.m.market} campaigns)` : `${a.x.m.customer_id} · ${a.x.m.label}`}</dd>
          <dt className={dt}>When</dt><dd className={dd}>{when}</dd>
          <dt className={dt}>Safety</dt><dd className={dd}>stops if the value or bidding type changed since you looked, or if the step is over the limit</dd>
          <dt className={dt}>Check</dt><dd className={dd}>read back from Google Ads and shown in the orders list</dd>
        </dl>
        <div className="flex gap-2 justify-end">
          <button type="button" onClick={onNo} className="rounded-xl px-4 py-2.5 font-bold border border-[#33416a] bg-[#1a2440]">Cancel</button>
          <button type="button" onClick={onYes} autoFocus className="rounded-xl px-4 py-2.5 font-bold bg-blue-500 text-white">Confirm change</button>
        </div>
      </div>
    </div>
  );
}

// compact stepper (owner 11-15: smaller text): [−big][−small] value [+small][+big] + apply button
// 4 steps (2 + 2) or 6 steps (3 + 3: seasonality ±25, owner 11-27 "add only the 25")
function Stepper({ steps, value, small, cls, onStep, apply, onApply }: { steps: [number, string][]; value: string; small: string; cls: string;
  onStep: (d: number) => void; apply: string | null; onApply: () => void }) {
  const half = steps.length / 2, six = steps.length === 6;
  const btn = 'bg-[#1a2440] border border-[#33416a] rounded-xl text-[13px] sm:text-sm font-semibold text-[#c3cbe0] min-h-[44px] px-1 sm:px-2 whitespace-nowrap hover:border-blue-400';
  return (
    <div className="flex flex-col gap-2 min-w-0">
      <div className={`grid ${six ? 'grid-cols-[repeat(3,minmax(32px,auto))_minmax(64px,1fr)_repeat(3,minmax(32px,auto))]' : 'grid-cols-[minmax(36px,auto)_minmax(36px,auto)_minmax(76px,1fr)_minmax(36px,auto)_minmax(36px,auto)]'} gap-1 sm:gap-1.5`} role="group">
        {steps.slice(0, half).map(([d, l]) => <button key={d} type="button" className={btn} onClick={() => onStep(d)}>{l}</button>)}
        <output aria-live="polite" className="flex flex-col items-center justify-center bg-[#0b1020] border border-[#33416a] rounded-xl p-1 min-w-0">
          <span className={`text-lg sm:text-xl font-extrabold leading-tight ${cls}`}>{value}</span><small className="text-[11px] sm:text-[13px] text-[#c3cbe0] text-center leading-tight break-words">{small}</small>
        </output>
        {steps.slice(half).map(([d, l]) => <button key={d} type="button" className={btn} onClick={() => onStep(d)}>{l}</button>)}
      </div>
      <button type="button" disabled={!apply} onClick={onApply}
        className="rounded-xl px-3 py-2.5 font-bold text-[14px] sm:text-[15px] text-white bg-blue-500 disabled:bg-[#1a2440] disabled:text-[#94a0bd] break-words">{apply ?? 'Pick a change'}</button>
    </div>
  );
}

const SUB = 'text-[13px] font-bold text-[#c3cbe0]';
const CARD = 'bg-[#121a2e] border border-[#24304d] rounded-xl p-3 flex flex-col gap-2 min-w-0';
const CENTS: [number, string][] = [[-0.05, '−0.05'], [-0.01, '−0.01'], [0.01, '+0.01'], [0.05, '+0.05']];
const PTS: [number, string][] = [[-0.05, '−5'], [-0.01, '−1'], [0.01, '+1'], [0.05, '+5']];
// owner 12-15: a bigger step on budget (±25), tCPA (±0.25) and tROAS (±25 pts). Same limits as before (pulse_settings).
const CENTS6: [number, string][] = [[-0.25, '−0.25'], [-0.05, '−0.05'], [-0.01, '−0.01'], [0.01, '+0.01'], [0.05, '+0.05'], [0.25, '+0.25']];
const PTS6: [number, string][] = [[-0.25, '−25'], [-0.05, '−5'], [-0.01, '−1'], [0.01, '+1'], [0.05, '+5'], [0.25, '+25']];
const BUDGET6: [number, string][] = [[-25, '−25'], [-5, '−5'], [-1, '−1'], [1, '+1'], [5, '+5'], [25, '+25']];
const r2 = (v: number) => Math.round(v * 100) / 100;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const dCls = (d: number) => (d > 0 ? 'text-emerald-400' : d < 0 ? 'text-red-400' : 'text-[#94a0bd]');

function Detail({ x, p, per, R, P, orders, dt, setDt, steps, setStep, sel, setSel, onAsk, S, co, needCo, hdr }: {
  x: D; p: PV; per: Per; R: Range | null; P: Pulse; orders: Order[]; dt: string; setDt: (t: string) => void;
  steps: Record<string, number>; setStep: (k: string, v: number) => void; sel: string | null; setSel: (v: string | null) => void;
  onAsk: (a: Ask) => void; S: (k: string, d: number) => number; co?: COState; needCo: (from: string, to: string) => void;
  hdr: Record<string, string>;
}) {
  // owner 12-15: optional campaign columns (saved in this browser)
  const [cols, setCols] = useState({ impr: false, ctr: false });
  useEffect(() => { try { setCols(c => ({ ...c, ...JSON.parse(localStorage.getItem('mp_cols') || '{}') })); } catch { /* storage off */ } }, []);
  const setCol = (k: 'impr' | 'ctr', v: boolean) => { const n = { ...cols, [k]: v }; setCols(n); try { localStorage.setItem('mp_cols', JSON.stringify(n)); } catch { /* storage off */ } };
  useEffect(() => { if (dt === 'camps') needCo(p.from, p.to); }, [dt, p.from, p.to, needCo]);
  const coD = co && typeof co === 'object' ? co : null;
  const coOf = (id: string) => coD?.campaigns.find(c => c.campaign_id === id) ?? null;
  // owner 12-27: up to 7 days the split comes from Amazon's own by-tag report of each day. `coMiss` = days not split yet.
  const coDay = (() => { const m = coD?.markets.find(k => k.market === x.m.market); return m?.split === 'day' ? m : null; })();
  const coMiss = coDay?.missing ?? [], coNone = !!coDay && coMiss.length > 0 && addDays(p.from, coMiss.length - 1) === p.to;
  // owner 12-29 (AU): today's sales are newer than our last split of today → "not split yet" with the time of that split, not "hidden".
  const coLag = !!coDay && !coMiss.length && p.to === x.L.date && p.rev != null && x.fxA != null && p.rev * x.fxA - coDay.total > 1;
  const ilDT = (t?: string | null) => (t ? new Date(t).toLocaleString('en-GB', { timeZone: IL, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');
  const coRead = ilDT(coDay?.read_at), coHr = num(coDay?.hourly, 0);   // coHr = orders newer than the split, from the hourly report, not final
  // in the country's total already, but not yet in Amazon's campaign report (which can run hours behind)
  const coWait = coDay && p.rev != null && x.fxA != null ? Math.max(0, p.rev * x.fxA - coDay.total - coHr) : 0;
  // owner 12-30 ("Why it's not shown"): today, when the country total was read AFTER our last by-tag read, the missing orders wait for
  // OUR next read and import, not for Amazon. Only when our by-tag read is the newer one is it Amazon's campaign report that is behind.
  const coTagAt = coDay?.tags_read_at ?? null, coTotAt = x.status?.amz_today_read_at ?? null;
  const coOurs = p.to === x.L.date && !!coTotAt && (!coTagAt || Date.parse(coTagAt) < Date.parse(coTotAt));
  const coLast = coTagAt ? new Date(coTagAt).toLocaleTimeString('en-GB', { timeZone: IL, hour: '2-digit', minute: '2-digit' }) : '';
  const coWaitTxt = coOurs ? 'waiting for our next read' : 'waiting for Amazon';
  const coWaitTip = coOurs
    ? ` Amazon's country total was read at ${ilDT(coTotAt)} Israel, after our last campaign read${coTagAt ? ` (${ilDT(coTagAt)} Israel)` : ''}. Newer orders reach the campaigns with our next campaign read.`
    : coTagAt ? ` Our last campaign read (${ilDT(coTagAt)} Israel) is newer than the country total, and Amazon's campaign report did not have these sales yet.` : '';
  // owner 12-15: per-campaign orders come from the by-tag report; when it is more than 6 h old, say so next to the numbers
  const coAgeH = coD?.data_until ? (Date.now() - new Date(coD.data_until).getTime()) / 3600e3 : null;
  const coStale = !coDay && coAgeH != null && coAgeH > 6;
  const coUntil = coD?.data_until ? new Date(coD.data_until).toLocaleString('en-GB', { timeZone: IL, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  const HATCH = { backgroundImage: 'repeating-linear-gradient(135deg, rgba(148,160,189,.18) 0 4px, transparent 4px 8px)' };
  const COTIP = 'Commission estimate in ₪ = Amazon sales × the market\'s commission % (Amazon report date). Exact = only this campaign\'s visitors could have placed the order (our own click log, not Amazon data). '
    + 'Up to = Exact + every order where this campaign was one of several possible campaigns. Up to values overlap between campaigns: never add them up.';
  // owner 12-24: the market row shows COMMISSION, so campaigns show commission first too; sales stay small and named "sales"
  const cOf = (v: number | null | undefined) => (v == null || x.comm == null ? null : v * x.comm);
  const cTxt = (v: number | null | undefined) => (cOf(v) == null ? `sales ${ils(v)}` : `≈${ils(cOf(v))}`);
  const cTip = x.comm == null ? '' : ` Commission ≈ sales × ${(x.comm * 100).toFixed(1)}%.`;
  const amzCell = (id: string) => {
    if (co === undefined || co === 'loading') return <span className="text-[#94a0bd]">…</span>;
    const r = co === 'error' ? null : coOf(id);
    // 12-18: campaign with its OWN Amazon tag (market switch ON) = Amazon's exact per-tag number; 0 so far = hidden in "Other"
    // PS 17 12-18: total = own-tag part (exact) + the old rotation tags' pool Exact / Up to, shown apart, own tag first
    if (r?.tag_on) return (
      <span className="inline-flex flex-col items-center leading-tight whitespace-nowrap">
        {num(r.tag_exact, 0) > 0
          ? <span className="inline-flex flex-col items-center" title={`Amazon's own sales number for this campaign's tag: ${ils(r.tag_exact)} (${r.tag_items ?? 0} items).${cTip}`}>
              <b className="text-emerald-300">{cTxt(r.tag_exact)}</b>{x.comm != null && <small className="text-[11px] text-[#94a0bd]">sales {ils(r.tag_exact)} · {r.tag_items ?? 0} items{coDay?.final ? ' · final' : ''}</small>}
              {num(r.kept, 0) > 0 && <small className="text-[11px] text-[#c3cbe0]" title={`${ils(r.kept)} (${r.kept_items ?? 0} item${r.kept_items === 1 ? '' : 's'}) from Amazon's hourly report. Amazon's day view hides them in 'Other' because this campaign had too few items that day.`}>{num(r.kept, 0) >= num(r.tag_exact, 0) - 0.5 ? 'hourly count' : `${ils(r.kept)} hourly count`}</small>}
              {num(r.hourly, 0) > 0 && <small className="text-[11px] font-semibold text-amber-300" title={`${ils(r.hourly)} (${r.hourly_items ?? 0} item${r.hourly_items === 1 ? '' : 's'}) from Amazon's hourly report for this campaign's tag, last new order seen ${ilDT(r.hourly_at)} Israel. Amazon's next day split${coRead && p.from === p.to ? ` (last one: ${coRead} Israel)` : ''} corrects them.`}>{num(r.hourly, 0) >= num(r.tag_exact, 0) - 0.5 ? 'not final' : `${ils(r.hourly)} not final`}</small>}</span>
          : coNone || coWait > 1 ? <span className="inline-flex flex-col items-center text-[12px] text-amber-300" title={`No sale is known for this campaign yet.${coWait > 1 ? ` The country total already has ${ils(coWait)} more than the campaigns, so some of it can still land here.${coWaitTip}` : ''}`}>
              {coWait > 1 ? coWaitTxt : 'waiting for Amazon'}{coWait > 1 && coLast && <small className="text-[11px] text-[#94a0bd]">last read {coLast}</small>}</span>
          : <span className="text-[12px] text-[#94a0bd]" title="This campaign has its own Amazon tag, but Amazon has not shown it yet: below Amazon's low-volume line its orders sit in 'Other'.">hidden (in Other)</span>}
        {r.upto > 0 && <span className="rounded px-1 text-[12px] text-[#c3cbe0]" style={HATCH}
          title={`Orders on the OLD rotation tags (visits without the campaign tag), pool method. Sales: exact ${ils(r.exact)} (${r.exact_items} item${r.exact_items === 1 ? '' : 's'}) · Up to ${ils(r.upto)}. ${COTIP}`}>
          + old tags {cTxt(r.exact)}{r.upto > r.exact ? ` – ${cTxt(r.upto)}` : ''}</span>}
      </span>);
    if (!r || r.upto <= 0) return <span className="text-[#94a0bd]">—</span>;
    return (
      <span className="inline-flex flex-col items-center leading-tight whitespace-nowrap"
        title={`Sales: exact ${ils(r.exact)} (${r.exact_items} item${r.exact_items === 1 ? '' : 's'}) · Up to ${ils(r.upto)} (+${r.upto_only_items} shared item${r.upto_only_items === 1 ? '' : 's'}). ${COTIP}`}>
        <b className={r.exact > 0 ? 'text-emerald-300' : 'text-[#94a0bd]'}>{cTxt(r.exact)}</b>
        {r.upto > r.exact && <span className="rounded px-1 text-[12px] text-[#c3cbe0]" style={HATCH}>up to {cTxt(r.upto)}</span>}
      </span>
    );
  };
  const ac = x.m.acct_currency, mk = x.m.market;
  const st = (k: string) => steps[`${mk}:${k}`] ?? 0;
  const set = (k: string, v: number) => setStep(`${mk}:${k}`, r2(v));
  const pctLim = S('bid_step_pct', 0.5), ptsLim = S('troas_step_pts', 50) / 100, minB = S('bid_min_amount', 0.01), minR = S('troas_min', 0.05);
  const stratOf = (id: string | null) => x.strategies.find(s => s.strategy_id === id) ?? null;
  const usedBy = (id: string) => x.campaigns.filter(c => c.strategy_id === id).map(c => c.name ?? c.campaign_id);
  // owner 11-21: two tabs — the period view (always first, default) and Campaigns; the Money tab is folded into the first
  const tabs: [string, string][] = [['today', PER_LABEL[per]], ['camps', `Campaigns${x.campaigns.length + x.gCamps.length ? ` (${x.campaigns.length}${x.gCamps.length ? ` + ${x.gCamps.length} G` : ''})` : ''}`]];
  const [campF, setCampF] = useState<string>('all');

  const isH0 = per === 'today' || per === 'yday', ilNow = localNow(IL), waitR = per !== 'today' && !R;
  const fxA = x.fxA, fxAcc = x.fxAcc;
  // campaign days: today from the live read; other periods from the range read
  const cdSrc = per === 'today' ? (P.campaign_daily ?? []) : (R?.campaign_daily ?? []);
  const cdays = cdSrc.filter(c => c.market === mk && c.customer_id === x.m.customer_id && c.local_date >= p.from && c.local_date <= p.to);
  // Global campaign days: re-counted into this market's day (route v1.2)
  const gDays = !x.hasG ? [] : cdSrc.filter(c => x.gIds.includes(c.customer_id) && c.market === mk && c.local_date >= p.from && c.local_date <= p.to);
  const cdOf = (id: string, d: string) => [...cdays, ...gDays].filter(c => c.campaign_id === id && c.local_date === d);
  const campNames = Array.from(new Map([...x.campaigns.map(c => [c.campaign_id, c.name ?? c.campaign_id] as [string, string]),
    ...cdays.filter(c => num(c.clicks, 0) > 0 || num(c.cost, 0) > 0).map(c => [c.campaign_id, c.name ?? c.campaign_id] as [string, string])]).entries());
  // owner 11-26: one campaign = its own day rows for ANY period (Today / Yesterday = one day row). Google Ads numbers
  // only: click_log has no campaign, Amazon's report has no tag per campaign -> visitors, Amazon, commission, net = —
  const one = campF !== 'all';
  // owner 12-24: main and Global campaigns in ONE picker and ONE table. The view's currency = main account's, or Global's for a Global campaign.
  const gNames = Array.from(new Map([...x.gCamps.map(c => [c.campaign_id, c.name ?? c.campaign_id] as [string, string]),
    ...gDays.filter(c => num(c.clicks, 0) > 0 || num(c.cost, 0) > 0).map(c => [c.campaign_id, c.name ?? c.campaign_id] as [string, string])]).entries());
  // owner 12-24: both accounts in one row of buttons, highest spend of the period first
  const spOf = new Map<string, number>();
  cdays.forEach(c => spOf.set(c.campaign_id, (spOf.get(c.campaign_id) ?? 0) + num(c.cost, 0) * (x.fxAcc ?? 0)));
  gDays.forEach(c => spOf.set(c.campaign_id, (spOf.get(c.campaign_id) ?? 0) + num(c.cost, 0) * (x.gFx ?? 0)));
  const pickList = [...campNames.map(([id, nm]) => ({ id, nm, g: false })), ...gNames.map(([id, nm]) => ({ id, nm, g: true }))]
    .sort((a, b) => (spOf.get(b.id) ?? 0) - (spOf.get(a.id) ?? 0) || a.nm.localeCompare(b.nm));
  const oneG = one && gNames.some(([id]) => id === campF);
  const gCur = x.gAcc?.currency ?? 'ILS', vG = oneG || !x.hasAcct, vHas = x.hasAcct || x.hasG;
  const vAc = vG ? gCur : ac, vFx = vG ? x.gFx : x.fxAcc;
  const gHSrc = per === 'today' ? P.global_hours : per === 'yday' ? R?.global_hours : undefined;
  const gHrs = !x.hasG ? [] : (gHSrc ?? []).filter(r => r.market === mk && x.gIds.includes(r.customer_id) && r.local_date === p.to);
  const gAdd = (list: { cost: number | null; clicks: number | null; conv: number | null }[], k: 'cost' | 'clicks' | 'conv') =>
    list.reduce((a, r) => a + num(r[k], 0), 0) * (k === 'cost' ? (x.gFx ?? 0) / (vFx || 1) : 1);
  const gAtH = (h: number, k: 'cost' | 'clicks' | 'conv') => gAdd(gHrs.filter(r => r.local_hour === h), k);
  const gAtD = (d: string, k: 'cost' | 'clicks' | 'conv') => gAdd(gDays.filter(r => r.local_date === d), k);
  useEffect(() => { if (one) needCo(p.from, p.to); }, [one, p.from, p.to, needCo]);   // own-tag numbers also when picked here directly
  // owner 12-15: one campaign on Today / Yesterday = its real hours (v1.8 pulse_campaign_hourly); day total until they exist
  const [chData, setChData] = useState<Record<string, CHRow[] | 'loading' | 'error'>>({});
  const chKey = one && !oneG && isH0 && x.m.customer_id ? `${x.m.customer_id}|${campF}|${p.to}` : null;
  useEffect(() => {
    if (!chKey || chData[chKey]) return;
    setChData(s => ({ ...s, [chKey]: 'loading' }));
    fetch(`/api/admin/markets/campaign-hours?customer=${x.m.customer_id}&campaign=${campF}&date=${p.to}`, { headers: hdr, cache: 'no-store' })
      .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((j: CHRow[]) => setChData(s => ({ ...s, [chKey]: j })))
      .catch(() => setChData(s => ({ ...s, [chKey]: 'error' })));
  }, [chKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const chRows: CHRow[] | null = oneG ? (isH0 && gHSrc ? gHrs.filter(r => r.campaign_id === campF).map(r => ({ ...r, impressions: null })) : null)
    : chKey && Array.isArray(chData[chKey]) && (chData[chKey] as CHRow[]).length ? chData[chKey] as CHRow[] : null;
  const isH = isH0 && (!one || chRows != null);
  // 12-18: one campaign with its own Amazon tag -> credited revenue by CLICK day/hour in its Google Ads account zone (PS 17 §2c)
  const [rbc, setRbc] = useState<Record<string, RevByClick | 'loading' | null>>({});
  const tagOn = one && !!coOf(campF)?.tag_on;
  const rCust = x.m.customer_id ?? (oneG ? x.gAcc?.customer_id : null);   // sets only the clock: the market's own account = market time
  const rbcKey = tagOn && rCust ? `${rCust}|${campF}|${p.from}|${p.to}|${num(coOf(campF)?.tag_exact, 0)}` : null;   // a new number in the list = read this again
  useEffect(() => {
    if (!rbcKey || rbc[rbcKey] !== undefined) return;
    setRbc(s => ({ ...s, [rbcKey]: 'loading' }));
    fetch(`/api/admin/markets/campaign-revenue?customer=${rCust}&campaign=${campF}&from=${p.from}&to=${p.to}`, { headers: hdr, cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null)).then((j: RevByClick | null) => setRbc(s => ({ ...s, [rbcKey]: j })))
      .catch(() => setRbc(s => ({ ...s, [rbcKey]: null })));
  }, [rbcKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const rv = rbcKey && rbc[rbcKey] && rbc[rbcKey] !== 'loading' ? rbc[rbcKey] as RevByClick : null;
  const revOf = (d: string, h?: number) => !rv ? null
    : h == null ? (rv.days.find(x_ => x_.local_date === d)?.revenue ?? 0)
      : (rv.hours.find(x_ => x_.local_date === d && x_.local_hour === h)?.revenue ?? 0);
  // owner 12-24: the total is always Amazon's number for the campaign's tag (same as the campaign list)
  const rvDays = rv ? rv.days.filter(d => d.local_date >= p.from && d.local_date <= p.to) : [];
  const rvTot = rvDays.reduce((a, d) => a + num(d.revenue, 0), 0), rvItems = rvDays.reduce((a, d) => a + num(d.items, 0), 0);
  const rvRest = rv && isH ? rvTot - rv.hours.filter(h => h.local_date === p.to).reduce((a, h) => a + num(h.revenue, 0), 0) : 0;
  const estE = (r: { amz_earnings: number | null; amz_revenue: number | null }) => (r.amz_earnings != null ? num(r.amz_earnings, 0) : num(r.amz_revenue, 0) * num(x.comm, 0));
  type Row = { key: string; label: string; il: string; vis: number | null; norm: number; outs: number | null; cost: number | null; clicks: number | null;
    conv: number | null; items: number | null; rev: number | null; earn: number | null; fut: boolean; now: boolean; lag: boolean;
    ramz?: number | null };   // 12-18: one campaign's credited Amazon ₪ by click day/hour (campaign tag)
  const hourIl = (h: number) => pad(((h - x.L.h + ilNow.h) % 24 + 24) % 24) + ':00';
  const dayLabel = (d: string) => `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(d + 'T12:00:00Z').getUTCDay()]} ${dm(d)}`;
  const oneRows = (): Row[] => {
    if (chRows) return Array.from({ length: 24 }, (_, h) => {
      const c = chRows.find(r => r.local_hour === h), fut = per === 'today' && h > x.L.h;
      return { key: String(h), label: pad(h) + ':00', il: hourIl(h), vis: null, norm: 0, outs: null,
        cost: vHas ? (fut ? null : num(c?.cost, 0)) : null, clicks: fut ? null : num(c?.clicks, 0), conv: fut ? null : num(c?.conv, 0),
        items: null, rev: null, earn: null, fut, now: per === 'today' && h === x.L.h, lag: false, ramz: fut ? null : revOf(p.to, h) };
    });
    const out: Row[] = [];
    for (let d = p.to; d >= p.from; d = addDays(d, -1)) {
      const c1 = cdOf(campF, d), cs = (k: 'cost' | 'clicks' | 'conv') => c1.reduce((a, c) => a + num(c[k], 0), 0);
      out.push({ key: d, label: dayLabel(d), il: '', vis: null, norm: 0, outs: null, cost: vHas ? cs('cost') : null, clicks: cs('clicks'),
        conv: cs('conv'), items: rv ? num(rv.days.find(r => r.local_date === d)?.items, 0) || null : null, rev: null, earn: null, fut: false, now: d === x.L.date, lag: false, ramz: revOf(d) });
    }
    return out;
  };
  const rows: Row[] = one ? oneRows() : per === 'today'
    ? x.hours.map(h => ({ key: String(h.h), label: pad(h.h) + ':00', il: hourIl(h.h), vis: h.vis, norm: h.norm, outs: h.outs,
        cost: h.fut || !vHas ? null : num(h.cost, 0) + gAtH(h.h, 'cost'), clicks: h.fut ? null : num(h.clicks, 0) + gAtH(h.h, 'clicks'),
        conv: h.fut ? null : num(h.conv, 0) + gAtH(h.h, 'conv'), items: h.items, rev: h.rev, earn: h.earn, fut: h.fut, now: h.now, lag: h.lag }))
    : per === 'yday'
      ? Array.from({ length: 24 }, (_, h) => {
          const r = (R?.yesterday ?? []).find(y => y.market === mk && y.local_hour === h);
          return { key: String(h), label: pad(h) + ':00', il: hourIl(h), vis: num(r?.visitors, 0), norm: x.hours[h].norm, outs: num(r?.clickouts, 0),
            cost: vHas ? (x.hasAcct ? num(r?.gads_cost, 0) : 0) + gAtH(h, 'cost') : null, clicks: num(r?.gads_clicks, 0) + gAtH(h, 'clicks'), conv: num(r?.gads_conv, 0) + gAtH(h, 'conv'), items: num(r?.amz_items, 0),
            rev: num(r?.amz_revenue, 0), earn: r ? estE(r) : 0, fut: false, now: false, lag: false };
        })
      : (R?.days ?? []).filter(d => d.market === mk && d.local_date >= p.from && d.local_date <= p.to)
          .sort((a, b) => (a.local_date < b.local_date ? 1 : -1))   // newest first: the previous days right at the top
          .map(d => {
            return { key: d.local_date, label: dayLabel(d.local_date), il: '',
              vis: num(d.visitors, 0), norm: x.hours.reduce((a, h) => a + h.norm, 0), outs: num(d.clickouts, 0),
              cost: !vHas ? null : (x.hasAcct ? num(d.gads_cost, 0) : 0) + gAtD(d.local_date, 'cost'), clicks: num(d.gads_clicks, 0) + gAtD(d.local_date, 'clicks'),
              conv: num(d.gads_conv, 0) + gAtD(d.local_date, 'conv'), items: num(d.amz_items, 0), rev: num(d.amz_revenue, 0), earn: estE(d),
              fut: false, now: d.local_date === x.L.date, lag: d.local_date === x.L.date };
          });
  const T = (k: 'vis' | 'outs' | 'cost' | 'clicks' | 'conv' | 'items' | 'rev' | 'earn') => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  // owner 12-25: SPC in this table. By day = Amazon's day. By hour, or for one campaign, Amazon gives no split: one line for the period.
  const sv = p.sv, spcOn = per !== 'today' && !!sv, spcCamp = (id: string) => sv?.period?.campaigns.find(c => c.campaign_id === id) ?? null;
  const spcIls = (v: number | null | undefined) => (v == null || fxA == null ? null : v * fxA);
  const spcSum = !spcOn ? null : one ? spcIls(spcCamp(campF)?.amount) : p.spcIls;
  const spcLine = spcOn && (isH || one), spcDay = (d: string) => (spcOn && !spcLine ? spcIls(sv!.dayOf(d)) : null);
  const spcTd = 'text-cyan-300 font-bold', spcTh = 'Amazon pays SPC per click. Its own earning program: never inside the commission. No hours; the newest 3 days still change.';
  const c2 = (v: number | null) => (v == null ? '—' : v.toFixed(2));
  const toIls = (v: number | null, fx: number | null) => (v == null || fx == null ? null : v * fx);
  // owner 11-15 + 11-21: the header stays visible while the PAGE scrolls (sticky right under the filter bar); spend,
  // commission and net come first; Amazon items/revenue at the end. Wide screens: no inner scroll box.
  // owner 11-22: left-aligned, bigger numbers (15 px), headers centred vertically
  // owner 11-22 (2nd look): bigger (16 px), centred, every other row a slightly lighter shade
  const td = 'px-1.5 py-2 text-center whitespace-nowrap border-b border-[#24304d]';
  const th = 'px-1.5 py-2 text-center align-middle leading-tight bg-[#1a2440] text-[#94a0bd] text-[12px] uppercase tracking-wide font-bold sticky z-20 top-0 lg:top-[var(--mp-top,0px)] border-b border-[#33416a]';
  // page-sticky under the filter bar on wide screens; on phones the table scrolls sideways in its own box, so top 0
  const thTop = undefined;
  const flag = 'inline-block px-1.5 rounded bg-red-400/15 text-red-400 font-bold';
  const B = 'border-l border-[#33416a]';

  // ── seasonality (owner 11-21: first in the period tab, also kept in Bids & budgets)
  // owner 11-27: Google Ads' own range −90 … +999 % (rows set by Manager 6.10; these are only the fallbacks)
  const sRange = S('seas_step_range_pts', 1089), sCap = S('seas_cap_pts', 999), sFloor = S('seas_floor_pts', -90);
  // one box per account: the market's own account, and (owner 11-28) the Global account's adjustment for THIS geo only.
  // owner 11-15: targets are WHOLE percents; only a step that lands on 0 stops at ±0.1 (Google Ads takes no exact 0%).
  const seasTwo = x.hasAcct && x.hasG && !!x.gAcc;   // owner 12-24: both accounts' boxes next to each other
  const seasBox = (o: { k: string; label: string; seasNow: number | null; note?: React.ReactNode; g?: Ask['g'] }) => {
    const sd = st(o.k), nowPts = Math.round(((o.seasNow ?? 1) - 1) * 1000) / 10;
    const seasStep = (d: number) => {
      let t = Math.round(nowPts + sd + d);
      if (t === 0) t = d > 0 ? 0.1 : -0.1;
      t = clamp(t, Math.max(nowPts - sRange, sFloor), Math.min(nowPts + sRange, sCap));
      set(o.k, r2(t - nowPts));
    };
    const sdShown = sd === 0 ? 0 : (nowPts + sd) - Math.round(nowPts);
    // owner 11-22: compact — the label sits right next to the stepper (not at the far side)
    return (
      <div className={`bg-[#121a2e] border rounded-xl p-2.5 flex ${seasTwo ? 'flex-col justify-between h-full' : 'flex-wrap items-center'} gap-x-5 gap-y-2.5 ${o.g ? 'border-violet-400/40' : 'border-[#24304d]'}`}>
        <div className="flex flex-col min-w-0"><K>{o.label}</K><b className="text-[22px] font-extrabold text-white leading-tight">{o.seasNow == null ? 'none active' : sp(nowPts)}</b>
          {o.seasNow != null && <span className="text-[12px] text-[#94a0bd]">range {sp(Math.max(nowPts - sRange, sFloor))} … {sp(Math.min(nowPts + sRange, sCap))}</span>}
          {o.note && <span className={`text-[12px] text-[#94a0bd] ${seasTwo ? '' : 'max-w-[280px]'}`}>{o.note}</span>}</div>
        {o.g && P.settings.global_seasonality_enabled !== true ? <span className="text-[13px] text-[#94a0bd]">Not changeable per country yet. Budgets and bids of the {mk} Global campaigns are: open Campaigns and tap a campaign.</span>
          : o.seasNow != null && <div className={`w-full ${seasTwo ? '' : 'max-w-[460px]'}`}><Stepper steps={[[-25, '−25'], [-5, '−5'], [-1, '−1'], [1, '+1'], [5, '+5'], [25, '+25']]} value={sd === 0 ? '±0' : sp(sdShown)} small={`new ${sp(nowPts + sd)}`} cls={dCls(sd)}
          onStep={seasStep}
          apply={sd ? `Apply ${o.g ? `${mk} seasonality in Global` : 'seasonality'} ${sp(nowPts)} → ${sp(nowPts + sd)}` : null}
          onApply={() => onAsk({ x, kind: 'seasonality', from: o.seasNow as number, to: Math.round((1 + (nowPts + sd) / 100) * 1000) / 1000, unit: 'pts',
            title: o.g ? 'Seasonality · Global, this geo' : 'Seasonality', key: `${mk}:${o.k}`, g: o.g })} /></div>}
      </div>
    );
  };
  // Global, this geo: its own adjustment when one exists; until then the account-wide one is what applies (start from it)
  const gS = x.gSeas, gBase = gS?.seasonality ?? gS?.account_seasonality ?? null;
  const gTag = x.gAcc ? { cid: x.gAcc.customer_id, cur: x.gAcc.currency, camps: x.gCamps.map(c => c.name ?? c.campaign_id) } : undefined;
  const seasStrip = (
    <div className={seasTwo ? 'grid gap-3 md:grid-cols-2' : 'contents'}>
      {x.hasAcct && seasBox({ k: 'seas', label: 'Seasonality · main account · all its campaigns', seasNow: x.m.seasonality })}
      {x.hasG && gTag && seasBox({ k: 'gseas', label: `Seasonality · Global account · ${mk} campaigns only`, seasNow: gBase, g: gTag,
        note: gS?.seasonality != null ? `${x.gCamps.length} ${mk} campaign${x.gCamps.length > 1 ? 's' : ''} in the Global account`
          : <>No {mk} adjustment yet: the Global account-wide one ({gS?.account_seasonality != null ? sp(Math.round((gS.account_seasonality - 1) * 1000) / 10) : 'none'}) applies.{P.settings.global_seasonality_enabled === true && <> Apply creates the {mk} one for its {x.gCamps.length} campaign{x.gCamps.length > 1 ? 's' : ''}.</>}</> })}
    </div>
  );

  const G_TAG = <span className="inline-block flex-none ml-1.5 px-1.5 rounded-full border border-violet-400/50 text-violet-300 text-[11px] font-bold leading-[16px]" title="Global account campaign">G</span>;
  const periodTab = (
    <div className="flex flex-col gap-3">
      {seasStrip}
      {vHas && campNames.length + gNames.length > 0 && (
        <div className="flex gap-1.5 overflow-x-auto lg:flex-wrap lg:overflow-visible pb-0.5" role="group" aria-label="Campaign">
          {[{ id: 'all', nm: 'All campaigns', g: false }, ...pickList].map(({ id, nm, g: isG }) => (
            <button key={id} type="button" aria-pressed={campF === id} onClick={() => setCampF(id)}
              className={`flex-none px-3 py-1 rounded-full text-[13px] font-semibold border whitespace-nowrap ${campF === id ? 'bg-blue-500/15 border-blue-500 text-white' : 'bg-[#1a2440] border-[#33416a] text-[#94a0bd]'}`}>{nm}{isG && G_TAG}</button>
          ))}
        </div>
      )}
      {!one && x.hasG && !waitR && <p className="text-[13px] text-[#94a0bd] m-0"><b className="text-[#c3cbe0]">All campaigns</b> = {x.hasAcct ? <>main account {ils(p.ownIls)} + Global account {ils(p.gIls)}</> : <>Global account {ils(p.gIls)}</>}. A campaign with {G_TAG} is in the Global account.
        {isH0 && !gHSrc && <span className="text-amber-300"> The Global hours could not be read, so this table shows the main account only.</span>}</p>}
      {one && <p className="text-[13px] text-[#94a0bd] m-0"><b className="text-[#c3cbe0]">One campaign, by {isH ? 'hour' : 'day'}.</b> Per campaign: spend, clicks, CPC, Ads clickouts, Ads rate and Ads cost per clickout (Google Ads).
        {rv && <> The total is Amazon&apos;s number for this campaign&apos;s own tag{isH ? <>. Each order is shared between all the visits that could have placed it: visits of this day are at their hour, the rest is the <b className="text-[#c3cbe0]">Earlier visits</b> line</> : ', by Amazon report day'}; — means Amazon shows nothing for the tag.</>}
        {' '}Not split per campaign (shown as —): site visitors and site clickouts (our click log keeps the Google click id but not the campaign){rv ? '' : <> and
        Amazon items, revenue, commission and so net (no own-tag data in this view)</>}.</p>}
      {waitR ? <p className="text-sm text-[#94a0bd] m-0">Loading {PER_LABEL[per].toLowerCase()}…</p> : (
        <div className="overflow-x-auto lg:overflow-visible border border-[#24304d] rounded-xl">
          <table className="w-full min-w-[1060px] text-[16px] border-separate border-spacing-0">
            <thead><tr>
              <th style={thTop} className={`${th} text-left left-0 z-30 rounded-tl-xl`}>{isH ? 'Local' : 'Day'}</th>{isH && <th style={thTop} className={th}>IL</th>}
              <th style={thTop} className={`${th} ${B} text-white`}>Spend ₪</th>
              {rv ? <><th style={thTop} className={`${th} text-emerald-300`} title={`Sales on this campaign's own tag × commission %. ${isH ? `Hours = the visits' click hour (${rv.time_zone})` : 'Days = Amazon report day'}`}>Comm ≈₪{isH && <> <span className="normal-case">by click</span></>}</th>{spcOn && <th style={thTop} className={`${th} text-cyan-300`} title={spcTh}>SPC ₪</th>}<th style={thTop} className={th} title="Commission − spend. By hour only the total is shown: most of an order's commission belongs to earlier visits.">Net ₪</th></>
                : <><th style={thTop} className={`${th} text-emerald-300`}>Comm ≈₪</th>{spcOn && <th style={thTop} className={`${th} text-cyan-300`} title={spcTh}>SPC ₪</th>}<th style={thTop} className={th}>Net ₪</th></>}
              <th style={thTop} className={`${th} ${B}`}>Clicks</th><th style={thTop} className={th}>CPC {sym(vAc).trim()}</th>
              <th style={thTop} className={`${th} ${B}`}>Visitors</th><th style={thTop} className={th}>Normal</th><th style={thTop} className={th}>Clickouts</th><th style={thTop} className={th}>Rate</th><th style={thTop} className={th}>Cost / clickout</th>
              <th style={thTop} className={`${th} ${B}`} title="Google Ads Clickouts conversion">Ads clickouts</th><th style={thTop} className={th}>Ads rate</th><th style={thTop} className={th}>Ads cost / clickout</th>
              <th style={thTop} className={`${th} ${B}`}>Amazon items</th><th style={thTop} className={`${th} rounded-tr-xl`}>{rv ? 'Sales ₪' : `Revenue ${x.m.currency}`}</th>
            </tr></thead>
            <tbody>
              {(() => {
                const sI = vHas ? toIls(T('cost'), vFx) : null, eI = one || x.comm == null ? null : toIls(T('earn'), fxA), net = sI != null && eI != null ? eI + (spcSum ?? 0) - sI : null;
                const f = 'bg-[#1a2440]', spcT = spcOn && <td className={`${td} ${f} ${spcTd}`}>{ils(spcSum)}</td>;
                return (
                  <tr className="font-bold">
                    <td className={`${td} ${f} text-left sticky left-0`}>Total</td>{isH && <td className={`${td} ${f}`} />}
                    <td className={`${td} ${f} ${B} text-white`}>{vHas ? ils(sI) : '—'}</td>
                    {rv ? (() => { const ra = rvTot; return <>
                      <td className={`${td} ${f} text-emerald-300`}>{ra > 0 && x.comm != null ? '≈' + ils(cOf(ra)) : '—'}</td>{spcT}<td className={`${td} ${f} ${netCls(ra > 0 && x.comm != null && sI != null ? ra * x.comm + (spcSum ?? 0) - sI : null)}`}>{ra > 0 && x.comm != null && sI != null ? ilsS(ra * x.comm + (spcSum ?? 0) - sI) : '—'}</td></>; })()
                      : <><td className={`${td} ${f} text-emerald-300`}>{eI == null ? '—' : '≈' + ils(eI)}</td>{spcT}
                    <td className={`${td} ${f} ${netCls(net)}`}>{ilsS(net)}</td></>}
                    <td className={`${td} ${f} ${B}`}>{vHas ? n0(T('clicks')) : '—'}</td>
                    <td className={`${td} ${f}`}>{vHas ? c2(ratio(T('cost'), T('clicks'))) : '—'}</td>
                    <td className={`${td} ${f} ${B}`}>{one ? '—' : n0(T('vis'))}</td><td className={`${td} ${f}`}>{per === 'today' ? `${n0(x.normT)} by now` : '—'}</td>
                    <td className={`${td} ${f}`}>{one ? '—' : n0(T('outs'))}</td><td className={`${td} ${f}`}>{!one && T('vis') ? pct(T('outs') / T('vis')) : '—'}</td>
                    <td className={`${td} ${f}`}>{!one && T('cost') && T('outs') ? (T('cost') / T('outs')).toFixed(2) : '—'}</td>
                    <td className={`${td} ${f} ${B}`}>{vHas ? n1(T('conv')) : '—'}</td>
                    <td className={`${td} ${f}`}>{vHas ? pct(ratio(T('conv'), T('clicks'))) : '—'}</td>
                    <td className={`${td} ${f}`}>{vHas ? c2(ratio(T('cost'), T('conv'))) : '—'}</td>
                    <td className={`${td} ${f} ${B}`}>{rv ? (rvItems ? n0(rvItems) : '—') : one ? '—' : n0(T('items'))}</td><td className={`${td} ${f}`}>{rv ? (rvTot > 0 ? ils(rvTot) : '—') : one ? '—' : money(x.m.currency, T('rev'))}</td>
                  </tr>
                );
              })()}
              {spcLine && spcSum != null && (
                <tr className="bg-cyan-400/[.06] text-[#c3cbe0]" title="Amazon reports SPC per day, without hours, and per campaign only for the whole period.">
                  <td className={`${td} text-left sticky left-0 bg-[#13283c] font-semibold`} colSpan={isH ? 2 : 1}>SPC, whole {p.nDays > 1 ? 'period' : 'day'}</td>
                  <td className={`${td} ${B}`}>—</td><td className={td}>—</td><td className={`${td} ${spcTd}`}>{n1(spcSum)}</td><td className={`${td} text-emerald-400`}>+{n0(spcSum)}</td>
                  {Array.from({ length: 12 }, (_, i) => <td key={i} className={`${td} ${[0, 2, 7, 10].includes(i) ? B : ''}`}>—</td>)}
                </tr>)}
              {rvRest > 0.5 && x.comm != null && (
                <tr className="bg-emerald-400/[.06] text-[#c3cbe0]" title="Orders Amazon reported on this day, shared to visits of earlier days">
                  <td className={`${td} text-left sticky left-0 bg-[#15263a] font-semibold`} colSpan={2}>Earlier visits</td>
                  <td className={`${td} ${B}`}>—</td><td className={`${td} font-bold text-emerald-300`}>{n1(cOf(rvRest))}</td>{spcOn && <td className={td}>—</td>}
                  {Array.from({ length: 12 }, (_, i) => <td key={i} className={`${td} ${[1, 3, 8, 11].includes(i) ? B : ''}`}>—</td>)}
                  <td className={td}>{ils(rvRest)}</td>
                </tr>)}
              {rows.map((r, ri) => {
                const zb = ri % 2 ? 'bg-[#172140]' : 'bg-[#121a2e]';
                const rate = r.vis ? (r.outs ?? 0) / r.vis : null;
                const lowV = isH && r.vis != null && !r.now && r.norm >= x.stuckMin && r.vis < x.stuckRatio * r.norm;
                const sI = vHas ? toIls(r.cost, vFx) : null, eI = x.comm == null ? null : toIls(r.earn, fxA);
                const spc = spcOn && !spcLine ? spcDay(r.key) : null, spcNew = spc != null && sv!.fresh(r.key);
                const net = sI != null && eI != null ? eI + (spc ?? 0) - sI : null;
                const spcC = spcOn && <td className={`${td} ${spc == null ? 'text-[#94a0bd]' : spcTd}`} title={spcLine ? undefined : spc == null ? 'Amazon has no SPC number for this day yet' : spcNew ? 'Still updating' : undefined}>{spc == null ? (spcLine ? '—' : <small className="font-semibold">not in yet</small>) : <>{n0(spc)}{spcNew && <span className="text-amber-300"> •</span>}</>}</td>;
                const lag = per === 'today' && (x.amzStale || r.lag) ? 'bg-violet-400/10' : '';
                return (
                  <tr key={r.key} className={`${r.fut ? 'opacity-45 text-[#94a0bd]' : ''} ${r.now && per === 'today' ? 'bg-yellow-400/10' : zb}`}>
                    <td className={`${td} sticky left-0 ${r.now && per === 'today' ? 'bg-[#2a2c2a]' : zb}`}>{r.label}</td>{isH && <td className={td}>{r.il}</td>}
                    <td className={`${td} ${B} font-bold text-white`}>{vHas ? (r.fut ? '—' : n0(sI)) : '—'}</td>
                    {rv ? <><td className={`${td} font-bold text-emerald-300`}>{r.fut || !num(r.ramz, 0) || x.comm == null ? '—' : n1(cOf(r.ramz))}</td>{spcC}
                      {(() => { const nv = isH || sI == null || x.comm == null || rvTot <= 0 ? null : num(r.ramz, 0) * x.comm - sI;
                        return <td className={`${td} ${netCls(nv)}`}>{nv == null ? '—' : Math.round(nv) === 0 ? '0' : (nv > 0 ? '+' : '−') + n0(Math.abs(nv))}</td>; })()}</>
                    : <><td className={`${td} font-bold text-emerald-300 ${lag}`}>{r.fut || eI == null ? '—' : n0(eI)}</td>{spcC}
                    <td className={`${td} ${netCls(net)}`}>{r.fut || net == null ? '—' : Math.round(net) === 0 ? '0' : (net > 0 ? '+' : '−') + n0(Math.abs(net))}</td></>}
                    <td className={`${td} ${B}`}>{vHas ? n0(r.clicks) : '—'}</td>
                    <td className={td}>{vHas ? c2(ratio(r.cost, r.clicks)) : '—'}</td>
                    <td className={`${td} ${B}`}>{n0(r.vis)}</td>
                    <td className={td}>{one ? '—' : lowV ? <span className={flag}>{n1(r.norm)}</span> : isH ? n1(r.norm) : n0(r.norm)}</td>
                    <td className={td}>{n0(r.outs)}</td>
                    <td className={td}>{rate != null && rate < x.judgeCo && (r.vis ?? 0) >= 4 ? <span className={flag}>{pct(rate)}</span> : pct(rate)}</td>
                    <td className={td}>{r.cost && r.outs ? (r.cost / r.outs).toFixed(2) : '—'}</td>
                    <td className={`${td} ${B}`}>{vHas ? n1(r.conv) : '—'}</td>
                    <td className={td}>{vHas ? pct(ratio(r.conv, r.clicks)) : '—'}</td>
                    <td className={td}>{vHas ? c2(ratio(r.cost, r.conv)) : '—'}</td>
                    <td className={`${td} ${B} ${lag}`}>{n0(r.items)}</td><td className={`${td} ${lag}`}>{rv ? (num(r.ramz, 0) > 0 ? ils(r.ramz) : '—') : money(x.m.currency, r.rev)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[13px] text-[#94a0bd]">
        {per === 'today' && <><span><i className="inline-block w-[11px] h-[11px] rounded-sm mr-1 align-[-1px] bg-yellow-400/20" />current hour</span>
          <span><i className="inline-block w-[11px] h-[11px] rounded-sm mr-1 align-[-1px] bg-violet-400/20" />Amazon still coming in</span></>}
        {p.notIn && <span className="text-amber-400">Amazon&apos;s report is still on the day before; {dm(p.notIn)} is not in yet (see Yesterday for the full pair).</span>}
        {spcOn && !spcLine && <span><b className="text-amber-300">•</b> SPC of the newest 3 days still changes</span>}
        {spcOn && one && spcSum == null && <span>SPC: Amazon shows no number for this campaign&apos;s tag in this period (low-volume rows are hidden).</span>}
        <span>Amazon read {agoTxt(x.readAge)}{x.mtd?.last_new_order ? ` · last new order ${ilTime(x.mtd.last_new_order)} IL` : ''}</span>
      </div>
      {/* was the Money tab (owner 11-21: fold it in) */}
      <p className="text-[13px] text-[#94a0bd] m-0 leading-relaxed">
        {x.commUnset ? <span className="text-amber-400">No commission % on the {mk} market row yet, so no ₪ estimate. </span>
          : <>Commission ≈ revenue × <b className="text-[#c3cbe0]">{(num(x.comm, 0) * 100).toFixed(2)}%</b>{x.act != null && <> (actual this month <b className={Math.abs(x.act - num(x.comm, 0)) >= 0.005 ? 'text-amber-400' : 'text-[#c3cbe0]'}>{(x.act * 100).toFixed(1)}%</b>)</>}
            {' '}× FX{fxA != null ? ` (${x.m.currency} ${fxA < 0.1 ? `100 = ₪${(fxA * 100).toFixed(2)}` : `1 = ₪${fxA.toFixed(2)}`})` : ''}. Amazon&apos;s report has no earnings, so this is an estimate. </>}
        {x.mtd && <>Month-to-date (Amazon, ads tags): {n0(x.mtd.items)} items · {money(x.m.currency, x.mtd.revenue)} · earnings {money(x.m.currency, x.mtd.earnings)}. </>}
        {x.status?.job_last_error && <span className="text-amber-400">Last job error: {x.status.job_last_error}</span>}
      </p>
      {per === 'today' && (
        <div className={`${CARD} max-w-[620px]`}>
          <div className="flex flex-wrap gap-x-3 items-baseline"><h3 className="m-0 text-[13px] font-bold text-white">By local hour</h3><span className="text-[12px] text-[#94a0bd]">bars = ad visitors · dashed = normal · strip = clickout rate</span></div>
          <Chart x={x} />
        </div>
      )}
    </div>
  );

  // ── Campaigns tab (owner 11-22): ONE view, no sub-tabs. Seasonality on top; one campaign table that joins
  // performance (period = the switch at the top) with budget + bidding; a click on a campaign opens its changes
  // right under it, the 2–3 change boxes on one line.
  const stratCards = (s: Strat) => {
    const uses = usedBy(s.strategy_id), t0 = num(s.target_value, 0), tk = `str:${s.strategy_id}`, tdv = st(tk);
    const ck = `cpc:${s.strategy_id}`, cdv = st(ck), c0 = num(s.max_cpc, 0), isR = s.target_kind === 'troas';
    const nC = `${uses.length} campaign${uses.length > 1 ? 's' : ''}`;
    return [
      <div key="t" className={CARD}>
        <span className={SUB}>{isR ? 'tROAS' : `tCPA · ${ac}`} · <span className="text-violet-300">shared</span></span>
        {s.target_value == null ? <span className="text-[13px] text-[#94a0bd]">No target set.</span> :
          <Stepper steps={isR ? PTS6 : CENTS6} cls={dCls(tdv)}
            value={tdv === 0 ? '±0' : isR ? (tdv > 0 ? '+' : '−') + Math.round(Math.abs(tdv) * 100) + ' pts' : (tdv > 0 ? '+' : '−') + cur2(ac, Math.abs(tdv))}
            small={isR ? `${roasTxt(t0)} → ${roasTxt(t0 + tdv)}` : `${cur2(ac, t0)} → ${cur2(ac, t0 + tdv)}`}
            onStep={d => set(tk, isR ? clamp(tdv + d, Math.max(minR - t0, -ptsLim), ptsLim) : clamp(tdv + d, Math.max(minB - t0, -pctLim * t0), pctLim * t0))}
            apply={tdv ? `Apply ${isR ? `tROAS ${roasTxt(t0)} → ${roasTxt(t0 + tdv)}` : `tCPA ${cur2(ac, t0)} → ${cur2(ac, t0 + tdv)}`} (${nC})` : null}
            onApply={() => onAsk({ x, kind: 'strategy_target', from: t0, to: r2(t0 + tdv), targetId: s.strategy_id, name: s.name ?? '', unit: isR ? 'roas' : 'money',
              title: isR ? 'Shared tROAS' : 'Shared tCPA', moves: uses, key: `${mk}:${tk}` })} />}
      </div>,
      <div key="c" className={CARD}>
        <span className={SUB}>Max CPC (bid limit) · {ac} · <span className="text-violet-300">shared</span></span>
        {s.max_cpc == null ? <span className="text-[13px] text-[#94a0bd]">No bid limit set on this strategy.</span> :
          <Stepper steps={CENTS} cls={dCls(cdv)} value={cdv === 0 ? '±0' : (cdv > 0 ? '+' : '−') + cur2(ac, Math.abs(cdv))}
            small={`${cur2(ac, c0)} → ${cur2(ac, c0 + cdv)}`}
            onStep={d => set(ck, clamp(cdv + d, Math.max(minB - c0, -pctLim * c0), pctLim * c0))}
            apply={cdv ? `Apply max CPC ${cur2(ac, c0)} → ${cur2(ac, c0 + cdv)} (${nC})` : null}
            onApply={() => onAsk({ x, kind: 'strategy_max_cpc', from: c0, to: r2(c0 + cdv), targetId: s.strategy_id, name: s.name ?? '', unit: 'money',
              title: 'Shared max CPC (bid limit)', moves: uses, key: `${mk}:${ck}` })} />}
      </div>,
    ];
  };
  const sharedNote = (s: Strat) => {
    const uses = usedBy(s.strategy_id);
    return <span className="text-[13px] text-[#94a0bd]">Shared strategy <b className="text-violet-300">{s.name}</b>: a change moves <b className="text-[#e8edf7]">{uses.length} campaign{uses.length > 1 ? 's' : ''}</b> — {uses.join(' · ') || '—'}.</span>;
  };
  // g = a campaign of the Global account (owner 11-28): its currency, and the order carries the Global account id
  const campEditor = (c: Camp, g?: Ask['g']) => {
    const ac = g ? g.cur : x.m.acct_currency;
    const b = num(c.budget_amount, 0), bk = `bud:${c.campaign_id}`, bd = st(bk);
    const tk = `tgt:${c.campaign_id}`, tdv = st(tk), t0 = num(c.bid_target, 0);
    const isR = ROAS_TYPES.includes(c.bid_type ?? ''), isC = CPA_TYPES.includes(c.bid_type ?? '');
    const s = g ? null : stratOf(c.strategy_id);
    const budgetCard = (
      <div key="b" className={CARD}>
        <span className={SUB}>Daily budget · {ac}</span>
        {c.budget_shared ? <span className="text-[13px] text-[#94a0bd]">Shared budget: change it in Google Ads.</span> :
          <Stepper steps={BUDGET6} value={bd === 0 ? '±0' : (bd > 0 ? '+' : '') + money(ac, bd)}
            small={`${money(ac, b)} → ${money(ac, b + bd)}`} cls={dCls(bd)}
            onStep={d => set(bk, clamp(bd + d, S('budget_min_amount', 1) - b, (S('budget_max_factor', 3) - 1) * b))}
            apply={bd ? `Apply budget ${money(ac, b)} → ${money(ac, b + bd)}` : null}
            onApply={() => onAsk({ x, kind: 'budget', from: b, to: r2(b + bd), targetId: c.campaign_id, name: c.name ?? '', unit: 'money', title: 'Daily budget', key: `${mk}:${bk}`, g })} />}
      </div>
    );
    const ownCard = (
      <div key="o" className={CARD}>
        {isC && c.bid_target != null ? <>
          <span className={SUB}>Bid target · tCPA · {ac}</span>
          <Stepper steps={CENTS6} value={tdv === 0 ? '±0' : (tdv > 0 ? '+' : '−') + cur2(ac, Math.abs(tdv))} small={`${cur2(ac, t0)} → ${cur2(ac, t0 + tdv)}`} cls={dCls(tdv)}
            onStep={d => set(tk, clamp(tdv + d, Math.max(minB - t0, -pctLim * t0), pctLim * t0))}
            apply={tdv ? `Apply tCPA ${cur2(ac, t0)} → ${cur2(ac, t0 + tdv)}` : null}
            onApply={() => onAsk({ x, kind: 'campaign_target', from: t0, to: r2(t0 + tdv), targetId: c.campaign_id, name: c.name ?? '', unit: 'money', title: 'tCPA (bid target)', key: `${mk}:${tk}`, g })} />
        </> : isR && c.bid_target != null ? <>
          <span className={SUB}>Bid target · tROAS</span>
          <Stepper steps={PTS6} value={tdv === 0 ? '±0' : (tdv > 0 ? '+' : '−') + Math.round(Math.abs(tdv) * 100) + ' pts'} small={`${roasTxt(t0)} → ${roasTxt(t0 + tdv)}`} cls={dCls(tdv)}
            onStep={d => set(tk, clamp(tdv + d, Math.max(minR - t0, -ptsLim), ptsLim))}
            apply={tdv ? `Apply tROAS ${roasTxt(t0)} → ${roasTxt(t0 + tdv)}` : null}
            onApply={() => onAsk({ x, kind: 'campaign_target', from: t0, to: r2(t0 + tdv), targetId: c.campaign_id, name: c.name ?? '', unit: 'roas', title: 'tROAS (bid target)', key: `${mk}:${tk}`, g })} />
        </> : <><span className={SUB}>Bid target</span><span className="text-[13px] text-[#94a0bd]">{c.bid_type === 'TARGET_SPEND' ? 'Maximize clicks: no target to change.' : 'No target the panel can change.'}</span></>}
      </div>
    );
    const cards = s ? [budgetCard, ...stratCards(s)] : [budgetCard, ownCard];
    return (
      <div className="flex flex-col gap-2.5 min-w-0">
        <button type="button" onClick={() => { setCampF(c.campaign_id); setDt('today'); }} className="self-start text-[13px] font-bold text-blue-400">
          See this campaign by {isH0 ? 'hour' : 'day'} ({PER_LABEL[per].toLowerCase()}) ›</button>
        <div className={`grid gap-3 ${cards.length === 3 ? 'lg:grid-cols-3' : 'md:grid-cols-2'}`}>{cards}</div>
        {s && sharedNote(s)}
        {(() => {   // 12-18: ad groups of a campaign with its own Amazon tag = ESTIMATE (reconciler shares by click's ad group)
          const ags = (coD?.adgroups ?? []).filter(a => a.campaign_id === c.campaign_id);
          if (!coOf(c.campaign_id)?.tag_on) return null;
          return (
            <div className={CARD}>
              <span className={SUB}>Ad groups · commission ≈₪ (sales) · <span className="text-amber-300">estimate</span></span>
              {!ags.length ? <span className="text-[13px] text-[#94a0bd]">No credited orders on this campaign&apos;s tag in this period yet.</span>
                : ags.map(a => <span key={a.ad_group_id ?? '-'} className="flex justify-between gap-3 text-[14px]"><span className="truncate">{a.ad_group_name ?? a.ad_group_id ?? 'no ad group'}</span><b className="text-white whitespace-nowrap">{cTxt(a.estimate)}{x.comm != null && <small className="font-semibold text-[#94a0bd]"> ({ils(a.estimate)})</small>}</b></span>)}
              <span className="text-[12px] text-[#94a0bd]">Each order on the campaign&apos;s tag is split over up to 5 of its recent clickouts by weight (owner rules); the split by ad group is an estimate. The campaign total is exact.</span>
            </div>
          );
        })()}
      </div>
    );
  };
  const bidType = (c: Camp) => {
    const s = stratOf(c.strategy_id);
    if (s) return s.target_kind === 'tcpa' ? 'tCPA' : 'tROAS';
    return CPA_TYPES.includes(c.bid_type ?? '') ? 'tCPA' : ROAS_TYPES.includes(c.bid_type ?? '') ? 'tROAS' : c.bid_type === 'TARGET_SPEND' ? 'Max clicks' : (c.bid_type ?? '—').toLowerCase().replace(/_/g, ' ');
  };
  const targetLabel = (c: Camp, cur: string | null = ac) => {
    const s = stratOf(c.strategy_id);
    if (s) return s.target_kind === 'troas' ? roasTxt(s.target_value) : cur2(cur, s.target_value);
    return c.bid_target == null ? '—' : ROAS_TYPES.includes(c.bid_type ?? '') ? roasTxt(c.bid_target) : cur2(cur, c.bid_target);
  };
  const stateTxt = (o: Order) => o.status === 'queued' ? 'Sending…' : o.status === 'running' ? 'Working…' : o.status === 'done' ? '✓ Done' : o.status === 'expired' ? '✗ Expired' : '✗ Not applied';
  const stateCls = (o: Order) => o.status === 'done' ? 'text-emerald-400' : o.status === 'queued' || o.status === 'running' ? 'text-blue-400' : 'text-red-400';
  const oVal = (o: Order, v: number) => o.kind === 'seasonality' ? sp((v - 1) * 100) : o.kind === 'budget' ? money(ac, v)
    : (o.kind === 'strategy_max_cpc' ? cur2(ac, v) : (ROAS_TYPES.includes(o.target_type ?? '') ? roasTxt(v) : cur2(ac, v)));
  const oWhat = (o: Order) => o.kind === 'seasonality' ? 'seasonality' : o.kind === 'budget' ? `${o.target_name} · budget`
    : o.kind === 'campaign_target' ? `${o.target_name} · target` : o.kind === 'strategy_target' ? `${o.target_name} · shared target` : `${o.target_name} · max CPC`;

  // campaign rows = enabled campaigns (can be changed) + any campaign that has numbers in the period.
  // owner 11-28: the same list twice — the market's own account, then its geo's campaigns in the Global account (g).
  // owner 12-24: ONE list for both accounts. Every row keeps its own account's currency, FX and order target (g); ₪ sums only.
  type CRow = { id: string; name: string; c: Camp | null; cost: number; clicks: number; conv: number; impr: number | null; ac: string | null; fx: number | null; g?: Ask['g'] };
  const campList = (groups: { src: Camp[]; days: CampDay[]; g?: Ask['g'] }[]) => {
  const rowsOf = ({ src, days, g }: { src: Camp[]; days: CampDay[]; g?: Ask['g'] }): CRow[] => {
    const base = { ac: g ? g.cur : x.m.acct_currency, fx: g ? x.gFx : x.fxAcc, g, cost: 0, clicks: 0, conv: 0, impr: null };
    const cmap = new Map<string, CRow>();
    src.forEach(c => cmap.set(c.campaign_id, { ...base, id: c.campaign_id, name: c.name ?? c.campaign_id, c }));
    days.forEach(d => { const r = cmap.get(d.campaign_id) ?? { ...base, id: d.campaign_id, name: d.name ?? d.campaign_id, c: null };
      r.cost += num(d.cost, 0); r.clicks += num(d.clicks, 0); r.conv += num(d.conv, 0);
      if (d.impressions != null) r.impr = (r.impr ?? 0) + num(d.impressions, 0);       // v1.8: null until the job has impressions
      cmap.set(d.campaign_id, r); });
    return Array.from(cmap.values()).filter(r => r.c || r.cost > 0 || r.clicks > 0 || (r.impr ?? 0) > 0);
  };
  const crows = groups.flatMap(rowsOf).sort((a, b) => b.cost * (b.fx ?? 0) - a.cost * (a.fx ?? 0) || (b.c ? 1 : 0) - (a.c ? 1 : 0));
  // sums in ₪; budget and per-click sums in the shared account currency, or ₪ when the accounts differ
  const oneCur = crows.length > 0 && crows.every(r => r.ac === crows[0].ac && r.fx === crows[0].fx), tAc = oneCur ? crows[0].ac : 'ILS', tFx = (oneCur ? crows[0].fx : 1) || 1;
  const totOf = (rs: CRow[]) => rs.reduce((a, r) => ({ cost: a.cost + r.cost * (r.fx ?? 0) / tFx, clicks: a.clicks + r.clicks, conv: a.conv + r.conv,
    budget: a.budget + num(r.c?.budget_amount, 0) * (r.fx ?? 0) / tFx,
    impr: r.impr == null ? a.impr : (a.impr ?? 0) + r.impr }), { cost: 0, clicks: 0, conv: 0, budget: 0, impr: null as number | null });
  const imprTd = (v: number | null, cls: string) => cols.impr ? <td className={cls}>{v == null ? '—' : n0(v)}</td> : null;
  const ctrTd = (cl: number, v: number | null, cls: string) => cols.ctr ? <td className={cls}>{v ? pct(cl / v) : '—'}</td> : null;
  // owner 12-15: every column must fit without sideways scrolling -> tight padding, headers wrap to 2 lines
  const ctd = 'px-1.5 py-2 text-center whitespace-nowrap border-t border-[#24304d]';
  const cth = 'px-1.5 py-2 text-center align-middle whitespace-normal leading-tight text-[#94a0bd] text-[12px] uppercase tracking-wide font-bold bg-[#1a2440]';
  const COLS = 12 + (cols.impr ? 1 : 0) + (cols.ctr ? 1 : 0) + (spcOn ? 1 : 0);
  // owner 12-25: SPC per campaign = only its own tag. Campaign rows + not tied = the market's SPC, always.
  const SPC_NONE = 'Amazon shows no SPC row for this campaign in this period. It hides low-volume rows, so this is not a zero.';
  const spcCell = (id: string) => { const c = spcCamp(id); return !c ? <span className="text-[#94a0bd]" title={SPC_NONE}>—</span>
    : <span className="inline-flex flex-col leading-tight" title={`${money(x.m.currency, c.amount)} on tag ${c.tag}`}><b className="text-cyan-300">{ils(spcIls(c.amount))}</b><small className="text-[11px] text-[#94a0bd]">{c.clicks} SPC clicks</small></span>; };
  const spcOf = (rs: { id: string }[]) => rs.reduce((a, r) => a + (spcIls(spcCamp(r.id)?.amount) ?? 0), 0);
  const exactOf = (rs: CRow[]) => coD ? rs.reduce((a, r) => { const c = coOf(r.id); return a + (c?.tag_on ? num(c.tag_exact, 0) : 0) + (c?.exact ?? 0); }, 0) : null;   // Exact values never overlap → may add
  const mainRows = crows.filter(r => !r.g), gRowsL = crows.filter(r => r.g);
  const totRows: [string, CRow[]][] = mainRows.length && gRowsL.length ? [[`All ${mk}`, crows], ['Main account', mainRows], ['Global account', gRowsL]]
    : [[`All ${mk}`, crows]];
  // owner 12-24 ("the commission doesn't sum up to 32"): the All row = the market's own number (same as the market row above);
  // what the campaigns don't explain is its own line, so the frame always adds up
  const exAll = exactOf(crows), mSales = waitR || p.rev == null || x.fxA == null ? null : p.rev * x.fxA;
  const restS = exAll == null || mSales == null || Math.abs(mSales - exAll) < 1 ? 0 : mSales - exAll;
  const spcRest = p.spcIls == null || !sv?.period ? 0 : p.spcIls - spcOf(crows), spcOld = spcIls(sv?.period?.shared.amount) ?? 0;
  const spcRestTd = <td className={ctd}><span className="inline-flex flex-col leading-tight"><b className="text-cyan-300">{ils(spcRest)}</b><small className="text-[11px] font-semibold text-[#94a0bd]">old tags {ils(spcOld)} · hidden {ils(spcRest - spcOld)}</small></span></td>;
  const campCards = (
    <div className="lg:hidden flex flex-col gap-2">
      {waitR && <span className="text-[13px] text-[#94a0bd]">Loading…</span>}
      {!waitR && crows.map(r => {
        const open = sel === `c:${r.id}`, c = r.c, sh = c && !r.g ? stratOf(c.strategy_id) : null, ac = r.ac, fxAcc = r.fx;
        const cell = (k: string, v: React.ReactNode, cls = 'text-white') => (
          <span className="flex flex-col min-w-0"><span className="text-[11px] font-semibold uppercase tracking-wide text-[#94a0bd] truncate">{k}</span><b className={`text-[15px] truncate ${cls}`}>{v}</b></span>);
        return (
          <div key={r.id} className={`border rounded-xl min-w-0 ${open ? 'border-blue-500 bg-[#1a2440]' : 'border-[#24304d] bg-[#121a2e]'} ${c ? '' : 'opacity-70'}`}>
            <button type="button" disabled={!c} aria-expanded={c ? open : undefined} onClick={() => c && setSel(open ? null : `c:${r.id}`)} className="w-full text-left p-2.5 flex flex-col gap-2 min-w-0">
              <span className="flex items-center gap-2 min-w-0"><span className="font-semibold flex items-center min-w-0 flex-1"><span className="truncate">{r.name}</span>{r.g && G_TAG}</span>{c && <span className={`text-lg ${open ? 'rotate-90 text-white' : 'text-[#94a0bd]'}`} aria-hidden>›</span>}</span>
              <span className="grid grid-cols-3 gap-x-2 gap-y-1.5">
                {cell('Spend', ils(toIls(r.cost, fxAcc)))}{cell('Clickouts', n1(r.conv))}{cell('Cost/CO', cur2(ac, ratio(r.cost, r.conv)))}
                {cell('Budget', c ? money(ac, num(c.budget_amount, 0)) : '—')}{cell('CPC', cur2(ac, ratio(r.cost, r.clicks)))}
                {cell(c ? bidType(c) + (sh ? ' · shared' : '') : 'Bid', c ? targetLabel(c, ac) : '—', sh ? 'text-violet-300' : 'text-white')}
              </span>
              <span className="flex items-baseline gap-2 text-[13px]"><span className="text-[11px] font-semibold uppercase tracking-wide text-[#94a0bd]">Comm ≈₪</span>{amzCell(r.id)}{spcOn && <><span className="ml-2 text-[11px] font-semibold uppercase tracking-wide text-[#94a0bd]">SPC</span>{spcCell(r.id)}</>}</span>
            </button>
            {open && c && <div className="border-t border-[#33416a] p-2 min-w-0">{campEditor(c, r.g)}</div>}
          </div>
        );
      })}
      {!waitR && crows.length > 0 && totRows.map(([l, rs]) => { const t = totOf(rs); return (
        <span key={l} className="text-[13px] text-[#c3cbe0]">{l}: spend <b className="text-white">{ils(t.cost * tFx)}</b> · clickouts {n1(t.conv)} · cost/CO {cur2(tAc, ratio(t.cost, t.conv))}</span>); })}
    </div>
  );
  // owner 12-24: the totals sit in their own frame, with a gap before the campaigns
  const TOT_BOX = '[&>tr>td]:bg-[#1b2a52] [&>tr>td:first-child]:border-l-2 [&>tr>td:last-child]:border-r-2 [&>tr:first-child>td]:border-t-2 [&>tr:last-child>td]:border-b-2 '
    + '[&>tr>td:first-child]:border-l-blue-400/70 [&>tr>td:last-child]:border-r-blue-400/70 [&>tr:first-child>td]:border-t-blue-400/70 [&>tr:last-child>td]:border-b-blue-400/70 '
    + '[&>tr:first-child>td:first-child]:rounded-tl-lg [&>tr:first-child>td:last-child]:rounded-tr-lg [&>tr:last-child>td:first-child]:rounded-bl-lg [&>tr:last-child>td:last-child]:rounded-br-lg';
  const campTable = (
    <div className="hidden lg:block bg-[#121a2e] border border-[#24304d] rounded-xl overflow-x-auto">
      <table className="w-full text-[16px] border-separate border-spacing-0">
        <thead><tr>
          <th className={`${cth} !text-left rounded-tl-xl`}>Campaign · {PER_LABEL[per].toLowerCase()}</th><th className={cth}>Budget / day</th>
          <th className={`${cth} text-white`}>Spend ₪</th>
          <th className={`${cth} cursor-help w-[96px]`} title={COTIP}>Comm ≈₪ ⓘ<br /><span className="normal-case font-semibold text-[10px]">sales below</span></th>
          {spcOn && <th className={`${cth} text-cyan-300`} title={spcTh}>SPC ₪</th>}
          <th className={cth}>Clickouts</th><th className={cth}>Cost / clickout</th>
          {cols.impr && <th className={cth} title="Google Ads impressions: few or none = the campaign is not being shown">Impr.</th>}
          <th className={cth}>Clicks</th>{cols.ctr && <th className={cth} title="Clicks ÷ impressions">CTR</th>}<th className={cth}>Avg. CPC</th><th className={cth}>Clickout rate</th>
          <th className={cth}>Bidding</th><th className={cth}>Target</th><th className={`${cth} rounded-tr-xl`} />
        </tr></thead>
        {!waitR && crows.length > 0 && <tbody className={TOT_BOX}>{totRows.map(([l, rs], ti) => { const t = totOf(rs), ex = ti === 0 && mSales != null ? mSales : exactOf(rs); return (
          <tr key={l} className={ti ? 'font-semibold text-[#c3cbe0] bg-[#1a2440]/60 text-[16px]' : 'font-bold text-white bg-[#1a2440] text-[19px]'}>
          <td className={`${ctd} !text-left`}>{l}{l === 'Global account' && G_TAG}</td><td className={ctd}>{money(tAc, t.budget)}</td>
          <td className={ctd}>{ils(t.cost * tFx)}</td>
          <td className={ctd} title={ti === 0 && mSales != null ? `Amazon's own report for ${mk}, all tags: the same number as in the market row.` : 'Sum of Exact only. Up to values overlap and are never added.'}>{ex == null ? '…' : ex <= 0 ? <span className="text-[#94a0bd]" title="Amazon shows no exact number for these campaigns in this period. Orders on hidden tags sit in 'Other', so this is not a zero.">—</span> : <span className="inline-flex flex-col leading-tight">{cTxt(ex)}{x.comm != null && <small className="text-[13px] font-semibold text-[#94a0bd]">sales {ils(ex)}</small>}</span>}</td>
          {spcOn && <td className={`${ctd} text-cyan-300`} title={ti === 0 ? `Amazon's own SPC total for ${mk}: the same number as in the market row.` : 'Sum of the campaigns Amazon shows.'}>{ti === 0 ? ils(p.spcIls) : spcOf(rs) > 0 ? ils(spcOf(rs)) : '—'}</td>}
          <td className={ctd}>{n1(t.conv)}</td><td className={ctd}>{cur2(tAc, ratio(t.cost, t.conv))}</td>
          {imprTd(t.impr, ctd)}<td className={ctd}>{n0(t.clicks)}</td>{ctrTd(t.clicks, t.impr, ctd)}<td className={ctd}>{cur2(tAc, ratio(t.cost, t.clicks))}</td><td className={ctd}>{pct(ratio(t.conv, t.clicks))}</td>
          <td className={ctd} colSpan={3} />
        </tr>); })}
          {restS !== 0 && (
            <tr className="font-semibold text-[#c3cbe0] text-[16px]" title={restS > 0
              ? "In Amazon's report for the market, but not shown under any campaign's tag. They can come from a campaign whose tag is hidden, or from other visits: we can't tell which."
              : "The campaign tags show more than Amazon's market total for this period. The two reports don't match here; cause not verified."}>
              <td className={`${ctd} !text-left`}>{restS > 0 ? 'Not tied to a campaign' : 'Reports differ'}{coDay && restS > 0 && <small className="block text-[12px] font-semibold text-[#94a0bd] whitespace-normal">sales: {[Math.min(num(coDay.other, 0), restS - num(coDay.old_tags, 0)) > 0.5 && `hidden by Amazon (Other) ${ils(Math.min(num(coDay.other, 0), restS - num(coDay.old_tags, 0)))}`, num(coDay.old_tags, 0) > 0.5 && `other tags ${ils(coDay.old_tags)}`,
                restS - num(coDay.other, 0) - num(coDay.old_tags, 0) > 1 && `${coMiss.length ? `not split yet (${coMiss.map(dm).join(', ')})` : coLag || p.to === x.L.date ? (coOurs ? `waiting for our next campaign read${coLast ? ` (last ${coLast})` : ''}` : "waiting for Amazon's campaign report") : num(coDay.other, 0) > 0 ? 'two readings differ' : 'not in Amazon\'s tag list'} ${ils(restS - num(coDay.other, 0) - num(coDay.old_tags, 0))}`].filter(Boolean).join(' · ')}</small>}</td><td className={ctd}>—</td><td className={ctd}>—</td>
              <td className={ctd}><span className="inline-flex flex-col leading-tight">{restS < 0 && x.comm != null ? `≈−${ils(-restS * x.comm)}` : restS < 0 ? `sales −${ils(-restS)}` : cTxt(restS)}{x.comm != null && <small className="text-[13px] font-semibold text-[#94a0bd]">sales {restS < 0 ? '−' : ''}{ils(Math.abs(restS))}</small>}</span></td>
              {spcOn && (restS > 0 && spcRest > 0.05 ? spcRestTd : <td className={ctd}>—</td>)}
              <td className={ctd} colSpan={COLS - (spcOn ? 5 : 4)} />
            </tr>)}
          {spcOn && restS <= 0 && spcRest > 0.05 && (
            <tr className="font-semibold text-[#c3cbe0] text-[16px]"><td className={`${ctd} !text-left`}>SPC not tied to a campaign</td><td className={ctd}>—</td><td className={ctd}>—</td><td className={ctd}>—</td>{spcRestTd}<td className={ctd} colSpan={COLS - 5} /></tr>)}</tbody>}
        {!waitR && crows.length > 0 && <tbody aria-hidden><tr><td colSpan={COLS} className="h-3 p-0" /></tr></tbody>}
        <tbody>
          {waitR && <tr><td colSpan={COLS} className={`${ctd} text-[#94a0bd]`}>Loading…</td></tr>}
          {!waitR && crows.map((r, ri) => {
            const open = sel === `c:${r.id}`, c = r.c, sh = c && !r.g ? stratOf(c.strategy_id) : null, ac = r.ac, fxAcc = r.fx;
            return (
              <Fragment key={r.id}>
                <tr onClick={() => c && setSel(open ? null : `c:${r.id}`)} aria-expanded={c ? open : undefined}
                  className={`${c ? 'cursor-pointer hover:bg-white/[.05]' : 'opacity-70'} ${open ? 'bg-[#1a2440]' : ri % 2 ? 'bg-[#172140]' : ''}`}>
                  <td className={`${ctd} !text-left font-semibold max-w-[300px] truncate`} title={r.name}><span className="flex items-center min-w-0"><span className="truncate">{r.name}</span>{r.g && G_TAG}{!c && <small className="flex-none ml-1.5 text-[12px] text-[#94a0bd]">not enabled</small>}</span></td>
                  <td className={ctd}>{c ? money(ac, num(c.budget_amount, 0)) : '—'}</td>
                  <td className={`${ctd} font-bold text-white`}>{ils(toIls(r.cost, fxAcc))}</td>
                  <td className={ctd}>{amzCell(r.id)}</td>{spcOn && <td className={ctd}>{spcCell(r.id)}</td>}
                  <td className={ctd}>{n1(r.conv)}</td>
                  <td className={`${ctd} bg-blue-500/5`}>{cur2(ac, ratio(r.cost, r.conv))}</td>
                  {imprTd(r.impr, ctd)}<td className={ctd}>{n0(r.clicks)}</td>{ctrTd(r.clicks, r.impr, ctd)}
                  <td className={`${ctd} bg-blue-500/5`}>{cur2(ac, ratio(r.cost, r.clicks))}</td>
                  <td className={`${ctd} bg-blue-500/5`}>{pct(ratio(r.conv, r.clicks))}</td>
                  <td className={ctd}>{c ? bidType(c) : '—'}</td>
                  <td className={ctd}>{c ? <span className="flex flex-col leading-tight"><b className="text-white">{targetLabel(c, ac)}</b>
                    {sh && <small className="text-[12px] text-violet-300">shared · {usedBy(sh.strategy_id).length} campaigns</small>}</span> : '—'}</td>
                  <td className={`${ctd} text-lg ${open ? 'text-white' : 'text-[#94a0bd]'}`}>{c ? <span className={`inline-block transition-transform ${open ? 'rotate-90' : ''}`}>›</span> : ''}</td>
                </tr>
                {open && c && <tr><td colSpan={COLS} className="bg-[#0f1730] border-t border-[#33416a] p-3">{campEditor(c, r.g)}</td></tr>}
              </Fragment>
            );
          })}
          {!waitR && !crows.length && <tr><td colSpan={COLS} className={`${ctd} text-[#94a0bd]`}>Campaign list appears after the next job run.</td></tr>}
        </tbody>
      </table>
    </div>
  );
  // owner 12-15: optional columns (like the KSP panel) — Impr. shows how "dead" a campaign is when it gets no clicks
  const colBar = (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-[13px] text-[#c3cbe0]">
      <span className="text-[#94a0bd] font-semibold">Columns:</span>
      {([['impr', 'Impressions'], ['ctr', 'CTR']] as ['impr' | 'ctr', string][]).map(([k, l]) => (
        <label key={k} className="inline-flex items-center gap-1.5 cursor-pointer select-none">
          <input type="checkbox" className="accent-blue-500 w-4 h-4" checked={cols[k]} onChange={e => setCol(k, e.target.checked)} />{l}
        </label>))}
    </div>
  );
  return <>{colBar}{campCards}{campTable}</>;
  };
  const gTzNote = !x.hasG || !x.gAcc ? null : (() => {   // owner 12-21: say which clock the Global numbers are on
        const gz = x.gAcc?.time_zone ?? IL;
        const onMkt = gDays.some(d => d.on_market_day), onG = gDays.some(d => !d.on_market_day);
        const gTzS = gz.split('/').pop()?.replace('_', ' '), mTzS = x.m.tz.split('/').pop()?.replace('_', ' ');
        return gz === x.m.tz || !gDays.length ? null : (
          <span className={`text-[12px] ${onG ? 'text-amber-300' : 'text-[#94a0bd]'}`}
            title={`Google reports the Global account on its own clock (${gz}). Its campaigns' hours are re-counted into this market's day (${x.m.tz}). Days before 14/12 have no hours and stay on the Global account's day.`}>
            {onMkt && !onG ? `on ${mTzS} time (re-counted from the ${gTzS} hours)` : onG && !onMkt ? `on ${gTzS} time (no hours for these days)` : `partly on ${gTzS} time (days before 14/12)`}
          </span>);
  })();
  const cidTxt = (id: string) => id.replace(/(\d{3})(\d{3})(\d{4})/, '$1-$2-$3');
  const ownHead = (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h3 className="m-0 text-[15px] font-bold text-white">All {mk} campaigns</h3>
      {x.m.customer_id && <span className="text-[12px] font-semibold text-[#94a0bd]">Main account {cidTxt(x.m.customer_id)} · {ac}</span>}
      {x.hasG && x.gAcc && <span className="text-[12px] font-semibold text-violet-300">Global account {cidTxt(x.gAcc.customer_id)} · {x.gAcc.currency}{G_TAG}</span>}
      {gTzNote}
    </div>
  );

  // MP2 12-15: the market's Amazon orders by campaign link: Exact total, one grey Not linked row (never spread over campaigns),
  // and a folded line for campaigns with Amazon orders that are not in the lists above (paused / other).
  const coM = coD?.markets.find(m => m.market === mk) ?? null;
  const shownIds = new Set([...x.campaigns, ...x.gCamps].map(c => c.campaign_id)
    .concat([...cdays, ...gDays].filter(d => num(d.cost, 0) > 0 || num(d.clicks, 0) > 0).map(d => d.campaign_id)));
  // a campaign belongs here when it is this market's own, or a Global-account campaign whose orders came on this market's tags
  const isMine = (c: COCamp) => c.campaign_market === mk || (c.campaign_market === 'GLOBAL' && c.tag_markets.includes(mk));
  const otherCamps = (coD?.campaigns ?? []).filter(c => isMine(c) && !shownIds.has(c.campaign_id) && c.upto > 0);
  // owner 12-15: until the job reads the Global account (plan G1), its campaigns that brought this market's Amazon orders
  // still show in their own "Global account" section — same place the full Global table will take.
  const gPending = !x.hasG ? otherCamps.filter(c => c.campaign_market === 'GLOBAL') : [];
  const gPendingBox = gPending.length > 0 && (
    <div className="flex flex-col gap-2 border-t border-violet-400/30 pt-3 mt-1">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="m-0 text-[15px] font-bold text-white">Global account · {mk} campaigns</h3>
        <span className="text-[12px] font-semibold text-violet-300 border border-violet-400/40 rounded-full px-2">412-627-9039</span>
        <span className="text-[13px] text-[#94a0bd]">spend, clicks, budget and bid controls come here next</span>
      </div>
      <div className="bg-[#121a2e] border border-[#24304d] rounded-xl overflow-x-auto">
        <table className="w-full text-[16px] border-separate border-spacing-0">
          <thead><tr>
            <th className="px-3 py-2 text-left text-[#94a0bd] text-[12px] uppercase tracking-wide font-bold bg-[#1a2440] rounded-tl-xl">Campaign · {PER_LABEL[per].toLowerCase()}</th>
            <th className="px-3 py-2 text-left text-[#94a0bd] text-[12px] uppercase tracking-wide font-bold bg-[#1a2440] rounded-tr-xl cursor-help" title={COTIP}>Comm ≈₪ ⓘ</th>
          </tr></thead>
          <tbody>
            {gPending.map((c, i) => (
              <tr key={c.campaign_id} className={i % 2 ? 'bg-[#172140]' : ''}>
                <td className="px-3 py-2 border-t border-[#24304d] font-semibold max-w-[380px] truncate" title={c.campaign_name ?? c.campaign_id}>{c.campaign_name ?? c.campaign_id}</td>
                <td className="px-3 py-2 border-t border-[#24304d]">{amzCell(c.campaign_id)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
  const amzBox = (
    <div className={CARD}>
      <div className="flex flex-wrap gap-x-3 items-baseline">
        <h3 className="m-0 text-[15px] font-bold text-white">Amazon orders by campaign</h3>
        <span className="text-[13px] text-[#94a0bd]">{PER_LABEL[per].toLowerCase()} · commission ≈₪, sales below · Amazon report date{coD?.clamped ? ` · from ${coD.earliest.slice(5)} (campaign ids start there)` : ''}</span>
      </div>
      {coStale && <span className="text-[13px] font-semibold text-amber-300 bg-amber-400/10 border border-amber-400/40 rounded-lg px-2.5 py-1.5">
        ⚠ Orders by campaign only go up to {coUntil} (Israel time). Newer Amazon orders are not in these numbers yet, so they are too low. The market totals above use another report and are up to date.</span>}
      {co === undefined || co === 'loading' ? <span className="text-[13px] text-[#94a0bd]">Loading…</span>
        : co === 'error' ? <span className="text-[13px] text-red-400">Not available right now.</span>
        : !coM ? <span className="text-[13px] text-[#94a0bd]">No Amazon orders in this period.</span>
        : <>
          {coDay ? <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
            {([['All sales, split by tag', coDay.total, 'text-white'], ['On campaigns', num(coDay.tag_exact, 0) - coHr, 'text-emerald-300'], ['Hidden by Amazon (Other)', num(coDay.other, 0), 'text-[#c3cbe0]'], ['Other tags', num(coDay.old_tags, 0), 'text-[#c3cbe0]']] as [string, number, string][]).map(([l, v, c]) => (
              <span key={l} className="flex flex-col"><small className="text-[11px] font-semibold uppercase tracking-wide text-[#94a0bd]">{l}</small><b className={`${c} text-[17px]`}>{cTxt(v)}</b>{x.comm != null && <small className="text-[12px] text-[#94a0bd]">sales {ils(v)}</small>}</span>))}
          </div>
          <span className="text-[13px] text-[#94a0bd] bg-white/[.03] rounded-lg px-2.5 py-1.5">Amazon&apos;s own report, read one {mk} day at a time. Main and Global campaigns are on the same day. {coMiss.length ? <b className="text-amber-300">Not split yet: {coMiss.map(dm).join(', ')}.</b> : null}{coDay.read_at ? ` Last read ${ilTime(coDay.read_at)}.` : ''}</span>
          {coHr > 0 && <span className="text-[13px] text-amber-200 bg-amber-400/10 border border-amber-400/30 rounded-lg px-2.5 py-1.5"><b>Hourly, not final: {cTxt(coHr)}</b> (sales {ils(coHr)}, {coDay.hourly_items ?? 0} item{coDay.hourly_items === 1 ? '' : 's'}), last new order seen {ilTime(coDay.hourly_at ?? '')}. Already in the campaigns&apos; numbers; Amazon&apos;s next day split corrects it.</span>}
          </> : <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
            <span className="flex flex-col"><small className="text-[11px] font-semibold uppercase tracking-wide text-[#94a0bd]">All orders</small><b className="text-white text-[17px]">{cTxt(coM.total)}</b>{x.comm != null && <small className="text-[12px] text-[#94a0bd]">sales {ils(coM.total)}</small>}</span>
            <span className="flex flex-col" title="Orders whose visitor pool held only one campaign (our click log)."><small className="text-[11px] font-semibold uppercase tracking-wide text-[#94a0bd]">Exact to one campaign</small><b className="text-emerald-300 text-[17px]">{cTxt(coM.exact)}</b>{x.comm != null && <small className="text-[12px] text-[#94a0bd]">sales {ils(coM.exact)}</small>}</span>
            <span className="flex flex-col rounded px-1" style={HATCH} title="Orders shared by 2+ possible campaigns: each of them shows it in its Up to."><small className="text-[11px] font-semibold uppercase tracking-wide text-[#94a0bd]">Shared (in Up to)</small><b className="text-[#c3cbe0] text-[17px]">{cTxt(coM.upto_only)}</b>{x.comm != null && <small className="text-[12px] text-[#94a0bd]">sales {ils(coM.upto_only)}</small>}</span>
            <span className="flex flex-col rounded px-1 bg-white/[.04]"><small className="text-[11px] font-semibold uppercase tracking-wide text-[#94a0bd]">Not linked</small><b className="text-[#94a0bd] text-[17px]">{cTxt(coM.not_linked)}</b>{x.comm != null && <small className="text-[12px] text-[#94a0bd]">sales {ils(coM.not_linked)}</small>}</span>
          </div>
          {coM.campaign_tags_on && <span className="text-[13px] text-emerald-200 bg-emerald-400/10 border border-emerald-400/30 rounded-lg px-2.5 py-1.5">
            <b>Campaign tags ON:</b> every campaign has its own Amazon tag, so its number is Amazon&apos;s exact one (sales {ils(coM.tag_exact)} so far in this period). A tag below Amazon&apos;s low-volume line shows as &quot;hidden (in Other)&quot;. Started 18/12: December is partial.</span>}
          <span className="text-[13px] text-[#94a0bd] bg-white/[.03] rounded-lg px-2.5 py-1.5">
            <b className="text-[#c3cbe0]">Not linked, sales {ils(coM.not_linked)}</b> = no campaign id on the visit {ils(coM.nl_no_id)} · no matching visit {ils(coM.nl_unmatched)} · organic tags {ils(coM.nl_static)} · not matched yet {ils(coM.nl_unreconciled)}. Never split over campaigns.
          </span>
          <span className="text-[12px] text-[#94a0bd]">Exact can be added up; Up to values overlap between campaigns and are never added. Exact = our own click log, not Amazon data.</span>
          </>}
        </>}
    </div>
  );
  const campsTab = (
    <div className="flex flex-col gap-3">
      {ownHead}
      {!x.hasAcct ? <p className="text-[14px] text-[#94a0bd] m-0">No own Google Ads account yet. When an account named like the others (e.g. <b>thewinnerS.ae {mk}</b>) appears under the manager account, this market links itself and its campaigns, budgets and bids appear here. No code change.</p>
        : null}
      {seasStrip}
      {vHas && campList([...(x.hasAcct ? [{ src: x.campaigns, days: cdays }] : []), ...(x.hasG && gTag ? [{ src: x.gCamps, days: gDays, g: gTag }] : [])])}
      {vHas && <span className="text-[13px] text-[#94a0bd]">Google Ads numbers · Clickouts = the Google Ads conversion · spend in ₪; budget, CPC and target in the campaign&apos;s own account currency · click a campaign to change its budget or bid, or to see it by {isH0 ? 'hour' : 'day'}. A change touches only that campaign{x.strategies.length ? ', unless it says "shared"' : ''}.</span>}
      {x.strategies.length > 0 && (
        <div className={CARD}>
          <h3 className="m-0 text-[15px] font-bold text-white">Shared bid strategies</h3>
          {x.strategies.map(s => {
            const open = sel === `s:${s.strategy_id}`;
            return (
              <div key={s.strategy_id} className="flex flex-col gap-2">
                <button type="button" aria-expanded={open} onClick={() => setSel(open ? null : `s:${s.strategy_id}`)}
                  className={`text-left flex flex-wrap gap-x-4 gap-y-1 items-baseline rounded-lg px-2.5 py-2 hover:bg-white/[.03] ${open ? 'bg-[#1a2440]' : ''}`}>
                  <b className="text-white text-[17px]">{s.target_kind === 'troas' ? roasTxt(s.target_value) : cur2(ac, s.target_value)}</b>
                  <span className="text-sm">{s.target_kind === 'troas' ? 'tROAS' : 'tCPA'}{s.max_cpc != null ? ` · max CPC ${cur2(ac, s.max_cpc)}` : ''}</span>
                  <span className="text-[13px] text-violet-300">{s.name} · {usedBy(s.strategy_id).length} campaigns</span>
                  <span className={`ml-auto text-lg ${open ? 'rotate-90 text-white' : 'text-[#94a0bd]'}`} aria-hidden>›</span>
                </button>
                {open && <div className="flex flex-col gap-2.5"><div className="grid md:grid-cols-2 gap-3">{stratCards(s)}</div>{sharedNote(s)}</div>}
              </div>
            );
          })}
        </div>
      )}
      {gPendingBox}
      {amzBox}
      <div className={CARD}>
        <div className="flex flex-wrap gap-x-3 items-baseline"><h3 className="m-0 text-[15px] font-bold text-white">Orders</h3><span className="text-[13px] text-[#94a0bd]">last 48 h · each change asks once, then shows the result here</span></div>
        {orders.slice(0, 10).map(o => (
          <div key={o.id} className="bg-[#1a2440] rounded-lg px-2.5 py-2 flex flex-col gap-0.5 text-sm">
            <span className={`font-bold ${stateCls(o)}`}>{stateTxt(o)}</span>
            <span><b className="text-white">{ilWhen(o.requested_at)}</b> · {oWhat(o)} {oVal(o, o.from_value)} → {oVal(o, o.to_value)}</span>
            {o.message && <span className="text-[13px] text-[#94a0bd]">{o.message}</span>}
          </div>
        ))}
        {!orders.length && <span className="text-[13px] text-[#94a0bd]">No orders in the last 48 h.</span>}
        {P.settings.orders_dry_run === true && <span className="text-[13px] text-amber-400">Test mode (orders_dry_run): orders are checked but not written to Google Ads.</span>}
      </div>
    </div>
  );

  // owner 12-25: "each number belongs exactly to one place": the sums are re-done here, from the numbers shown
  useEffect(() => { if (per !== 'today') needCo(p.from, p.to); }, [per, p.from, p.to, needCo]);
  const checks = per === 'today' || waitR ? [] : numberChecks({ sv, f: v => cur2(x.m.currency, v), ils,
    spendMarket: p.spendIls, spendCamps: cdays.reduce((a, c) => a + num(c.cost, 0), 0) * (fxAcc ?? 0) + gDays.reduce((a, c) => a + num(c.cost, 0), 0) * (x.gFx ?? 0),
    prodMarket: fxA == null ? null : p.rev * fxA, prodCamps: !coD ? null : coDay ? num(coDay.tag_exact, 0) : (coD.campaigns ?? []).filter(c => c.tag_on && c.tag_market ? c.tag_market === mk : c.campaign_market === mk || (c.campaign_market === 'GLOBAL' && c.tag_markets.includes(mk))).reduce((a, c) => a + (c.tag_on ? num(c.tag_exact, 0) : 0) + c.exact, 0),
    prodSplit: coDay ? { other: num(coDay.other, 0), old: num(coDay.old_tags, 0), missing: coMiss.map(dm), live: p.to === x.L.date, hourly: coHr } : null });
  const bad = checks.filter(c => c.ok === false).length, good = checks.filter(c => c.ok).length;
  const checkBox = checks.length > 0 && (
    <details className={`rounded-xl border px-3.5 py-2 text-[14px] ${bad ? 'border-amber-400/50 bg-amber-400/[.06]' : 'border-emerald-400/40 bg-emerald-400/[.05]'}`} open={bad > 0}>
      <summary className="cursor-pointer font-bold text-white">Number check: <span className={bad ? 'text-amber-300' : 'text-emerald-300'}>{good} of {checks.length} OK{bad ? ` · ${bad} to look at` : ''}</span></summary>
      <ul className="m-0 mt-1.5 p-0 list-none flex flex-col gap-1">{checks.map(c => (
        <li key={c.name} className="flex flex-wrap gap-x-2"><b className={c.ok ? 'text-emerald-300' : c.ok === false ? 'text-amber-300' : 'text-[#94a0bd]'}>{c.ok ? '✓' : c.ok === false ? '⚠' : '…'} {c.name}</b><span className="text-[#c3cbe0]">{c.text}</span></li>))}</ul>
    </details>);

  return (
    <section className="border-t border-[#33416a] bg-[#0f1730] p-3 sm:p-4 flex flex-col gap-3" aria-label={`${mk} detail`}>
      <div className="text-[14px] text-[#c3cbe0] bg-[#1a2440] rounded-xl px-3.5 py-2 [&_b]:text-white">{why(x)}</div>
      <div className="flex gap-1 flex-wrap" role="tablist">
        {tabs.map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={dt === k} onClick={() => setDt(k)}
            className={`px-3.5 py-1.5 rounded-lg text-sm font-semibold border ${dt === k ? 'bg-blue-500/15 border-blue-500 text-white' : 'bg-[#121a2e] border-[#33416a] text-[#c3cbe0]'}`}>{l}</button>
        ))}
      </div>
      {checkBox}
      {dt === 'camps' ? campsTab : periodTab}
    </section>
  );
}
