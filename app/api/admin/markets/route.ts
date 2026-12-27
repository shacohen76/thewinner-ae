// ============================================
// Admin Market Pulse API — /api/admin/markets
// ============================================
// Created: 2026-11-15 (Market Pulse panel, step 4); v1.1 (step 5): key in the x-admin-key header.
//
// One read for the admin "Markets" tab: the Postgres function
// `admin_market_pulse(p_market)` (service role only) returns settings, active
// markets (+ their Google Ads account, budget, seasonality), today's hours,
// the normal week, one market's month by day, FX, commission, job status,
// campaigns, recent orders and alerts. Every number is GROUP BY'd in the
// database; no raw rows reach the browser. All tunables (markets, thresholds,
// cadence) are rows in Supabase — this route has no market list of its own.
//
// v1.2 (2026-12-21, owner): Global-account campaigns on each MARKET's own day. Google reports the Global account's
// stats on the Global account's clock (Asia/Jerusalem); a market's own account may run on another one (CA =
// America/Toronto, 7 h behind). Before this, the panel put the Global account's Israel day next to the market's
// Toronto day. Now the Global campaign HOURS (pulse_campaign_hourly, written since 2026-12-14) are re-counted into the
// market's day; days before the first hourly row keep the Global account day. Every Global hour is counted once.
// Read-only; on any read error the RPC output is returned unchanged (old behaviour).
// ============================================

import { NextRequest, NextResponse } from 'next/server';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { adminAuthError } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

type CD = { customer_id: string; campaign_id: string; local_date: string; market: string; name: string | null;
  cost: number | null; clicks: number | null; conv: number | null; impressions?: number | null; on_market_day?: boolean };
type HR = { customer_id: string; campaign_id: string; market: string; local_date: string; local_hour: number;
  cost: number | null; clicks: number | null; conv: number | null; impressions: number | null };

const IL = 'Asia/Jerusalem';
const fmts = new Map<string, Intl.DateTimeFormat>();
const fmt = (tz: string) => {
  let f = fmts.get(tz);
  if (!f) fmts.set(tz, (f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit' })));
  return f;
};
// wall clock of instant t in tz, as a UTC number (for the offset) and its date
const wall = (t: number, tz: string) => {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(t)).map(x => [x.type, x.value]));
  return { ms: Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute), date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour };
};
// the instant when the wall clock in tz shows date + hour:00 (two passes settle DST edges)
const instantOf = (date: string, hour: number, tz: string) => {
  const g = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), hour);
  let t = g - (wall(g, tz).ms - g);
  t = g - (wall(t, tz).ms - t);
  return t;
};
const dayBefore = (d: string) => new Date(Date.parse(d) - 864e5).toISOString().slice(0, 10);

// back = which market day also gets its Global HOURS in `global_hours` (0 = today for the live read, 1 = yesterday for the range read)
async function globalOnMarketDay(sb: SupabaseClient, data: Record<string, unknown>, back: 0 | 1) {
  try {
    const cd = (data.campaign_daily as CD[] | undefined) ?? [];
    if (!cd.length) return data;
    const { data: accts, error: e1 } = await sb.from('pulse_accounts').select('customer_id,market,time_zone,multi_geo,ignored');
    if (e1 || !accts) return data;
    const gTz = new Map<string, string>(accts.filter(a => a.multi_geo).map(a => [String(a.customer_id), a.time_zone || IL]));
    const gDaily = cd.filter(r => gTz.has(r.customer_id));
    if (!gDaily.length) return data;
    // market clock = the market's own account time zone, else pulse_markets.overrides.time_zone (same rule as the RPC)
    const { data: pm, error: e2 } = await sb.from('pulse_markets').select('market,overrides');
    if (e2 || !pm) return data;
    const mTz = new Map<string, string>();
    for (const m of pm) { const tz = (m.overrides as Record<string, unknown> | null)?.time_zone; if (typeof tz === 'string') mTz.set(m.market, tz); }
    for (const a of accts) if (!a.multi_geo && !a.ignored && a.market && a.time_zone) mTz.set(a.market, a.time_zone);

    const from = gDaily.reduce((a, r) => (r.local_date < a ? r.local_date : a), gDaily[0].local_date);
    const hours: HR[] = [];
    for (let i = 0; ; i += 1000) {     // PostgREST caps a read at 1000 rows: page with a stable order
      const { data: h, error } = await sb.from('pulse_campaign_hourly')
        .select('customer_id,campaign_id,market,local_date,local_hour,cost,clicks,conv,impressions')
        .in('customer_id', Array.from(gTz.keys())).gte('local_date', dayBefore(from))
        .order('local_date').order('local_hour').order('campaign_id').range(i, i + 999);
      if (error || !h) return data;
      hours.push(...(h as HR[]));
      if (h.length < 1000) break;
    }
    if (!hours.length) return data;
    const hStart = new Map<string, string>();      // first Global date with hours, per account
    for (const h of hours) { const c = String(h.customer_id); if (!hStart.has(c) || h.local_date < hStart.get(c)!) hStart.set(c, h.local_date); }
    const names = new Map(gDaily.map(r => [r.campaign_id, r.name]));
    const agg = new Map<string, CD>();
    // v1.3 (2026-12-24, owner): the same hours, on the market's clock, so the hour table can show Global campaigns too
    const dayOf = new Map<string, string>();
    const target = (tz: string) => {
      if (!dayOf.has(tz)) { const d = wall(Date.now(), tz).date; dayOf.set(tz, back ? dayBefore(d) : d); }
      return dayOf.get(tz)!;
    };
    const gh = new Map<string, HR>();
    for (const h of hours) {
      const cust = String(h.customer_id), tz = mTz.get(h.market);
      const w = wall(instantOf(h.local_date, h.local_hour, gTz.get(cust)!), tz ?? gTz.get(cust)!), day = w.date;
      if (day < from) continue;                    // before the window: its other hours were not read
      const cid = String(h.campaign_id), k = `${cust}|${cid}|${h.market}|${day}`;
      if (day === target(tz ?? gTz.get(cust)!) && (Number(h.cost) || Number(h.clicks) || Number(h.conv))) {
        const hk = `${k}|${w.hour}`, q = gh.get(hk);
        gh.set(hk, { customer_id: cust, campaign_id: cid, market: h.market, local_date: day, local_hour: w.hour, impressions: null,
          cost: Number(q?.cost ?? 0) + Number(h.cost ?? 0), clicks: Number(q?.clicks ?? 0) + Number(h.clicks ?? 0), conv: Number(q?.conv ?? 0) + Number(h.conv ?? 0) });
      }
      const r = agg.get(k) ?? { customer_id: cust, campaign_id: cid, market: h.market, local_date: day, name: names.get(cid) ?? null,
        cost: 0, clicks: 0, conv: 0, impressions: 0, on_market_day: !!tz };
      r.cost = (r.cost ?? 0) + Number(h.cost ?? 0); r.clicks = (r.clicks ?? 0) + Number(h.clicks ?? 0);
      r.conv = (r.conv ?? 0) + Number(h.conv ?? 0); r.impressions = (r.impressions ?? 0) + Number(h.impressions ?? 0);
      agg.set(k, r);
    }
    for (const r of Array.from(agg.values())) { r.cost = Math.round((r.cost ?? 0) * 1e6) / 1e6; r.conv = Math.round((r.conv ?? 0) * 1e6) / 1e6; }
    // keep: own-account rows, and Global rows of the days before the hours begin (Global account day, as before)
    const keep = cd.filter(r => !gTz.has(r.customer_id) || r.local_date < (hStart.get(r.customer_id) ?? '9999'));
    return { ...data, campaign_daily: [...keep, ...Array.from(agg.values())], global_hours: Array.from(gh.values()) };
  } catch (e) {
    console.error('[admin/markets] Global market-day re-count failed (old behaviour kept):', (e as Error).message);
    return data;
  }
}

// v1.4 (2026-12-24, owner: "put an alert when we see a campaign doesn't have a tag"): campaigns the job saw in the last 24 h
// (own + Global accounts) that have no Amazon campaign tag (tag_pool gcmp row). `tag` = the exact name to create in Amazon,
// without Amazon's suffix, built from the market's existing campaign tags. null = could not be checked (shown as such).
async function untaggedCampaigns(sb: SupabaseClient) {
  try {
    const since = new Date(Date.now() - 864e5).toISOString();
    const [c, t, m] = await Promise.all([
      sb.from('pulse_campaigns').select('campaign_id,market,name,customer_id').gte('updated_at', since).order('campaign_id').limit(1000),
      sb.from('tag_pool').select('tag_id,program,campaign_id').eq('tag_type', 'gcmp').order('tag_id').limit(1000),
      sb.from('pulse_markets').select('market,amazon_program').eq('active', true),
    ]);
    // a full page means there may be more rows than PostgREST returns: better "not checked" than a false alert
    if (c.error || t.error || m.error || c.data.length >= 1000 || t.data.length >= 1000) throw new Error(c.error?.message ?? t.error?.message ?? m.error?.message ?? 'over 1000 rows');
    const has = new Set(t.data.map(r => String(r.campaign_id))), prefix = new Map<string, string>();
    for (const r of t.data) { const p = /^([a-z]+c)\d+-\d+$/.exec(r.tag_id); if (p) prefix.set(r.program, p[1]); }
    const prog = new Map(m.data.map(r => [r.market, r.amazon_program]));
    return c.data.filter(r => !has.has(String(r.campaign_id))).map(r => {
      const p = prefix.get(prog.get(r.market) ?? '');
      return { campaign_id: String(r.campaign_id), market: r.market, name: r.name, customer_id: String(r.customer_id), tag: p ? p + r.campaign_id : null };
    });
  } catch (e) {
    console.error('[admin/markets] campaign tag check failed:', (e as Error).message);
    return null;
  }
}

export async function GET(request: NextRequest) {
  const denied = adminAuthError(request, 'admin/markets');
  if (denied) return denied;

  // Optional: one market's month-by-day view. Market codes are 2–3 capital letters (pulse_markets check).
  const raw = (request.nextUrl.searchParams.get('market') || '').toUpperCase();
  const market = /^[A-Z]{2,3}$/.test(raw) ? raw : null;

  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  // Round 2 (2026-11-22): ?range=N → admin_market_pulse_range(N): per market per day for the last N account days,
  // yesterday by hour, and campaign days (owner: Yesterday / 7d / 14d / 30d / Month switch). Read-only, GROUP BY in DB.
  const rangeRaw = request.nextUrl.searchParams.get('range');
  if (rangeRaw != null) {
    const days = Math.min(62, Math.max(1, Number(rangeRaw) || 7));
    const { data, error } = await supabase.rpc('admin_market_pulse_range', { p_days: days });
    if (error) {
      console.error('[admin/markets] admin_market_pulse_range failed:', error.message);
      return NextResponse.json({ error: 'Range read failed' }, { status: 500 });
    }
    return NextResponse.json(await globalOnMarketDay(supabase, data, 1), { headers: { 'Cache-Control': 'no-store' } });
  }

  const { data, error } = await supabase.rpc('admin_market_pulse', { p_market: market });
  if (error) {
    console.error('[admin/markets] admin_market_pulse failed:', error.message);
    return NextResponse.json({ error: 'Market pulse read failed' }, { status: 500 });
  }
  const [live, untagged_campaigns] = await Promise.all([globalOnMarketDay(supabase, data, 0), untaggedCampaigns(supabase)]);
  return NextResponse.json({ ...live, untagged_campaigns }, { headers: { 'Cache-Control': 'no-store' } });
}
