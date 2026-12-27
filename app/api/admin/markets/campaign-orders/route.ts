// ============================================
// Admin Market Pulse — per-campaign Amazon orders  /api/admin/markets/campaign-orders?from=YYYY-MM-DD&to=YYYY-MM-DD
// (2026-12-15, MP2; method by PS 17, owner "Yes, approve it" 12-14)
// ============================================
// READ-ONLY. Calls the STABLE Supabase function pulse_campaign_orders(d0, d1) (service role only), which returns ₪ per
// campaign: Exact (the order's visitor pool held only this campaign) and Up to (Exact + every order this campaign
// may have brought). Up to values overlap between campaigns: never add them up. Per market: one Not linked total
// (no campaign id / unmatched / organic tags / not yet reconciled). Day = Amazon report date; earliest 2026-11-30
// (campaign ids in click_log are live since 11-27). The reconciler's single pick is never shown per campaign.
// 2026-12-27 (owner: "the total and the campaigns don't add up"): the function above dates a sale on the day it first
// showed in the month-to-date by-tag report. A tag that crosses Amazon's low-volume line brings its older sales with it,
// all on that one day. So for periods up to SHORT_DAYS the campaign numbers come from Amazon's by-tag report read ONE DAY
// AT A TIME (pulse_tag_daily): per day, tags + Other = Amazon's own total. A day not read yet is never guessed: its sales
// stay in "Not tied to a campaign".
// ============================================

import { NextRequest, NextResponse } from 'next/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { adminAuthError } from '@/lib/admin-auth';
import { SHORT_DAYS, tagDays } from '../tag-days';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const EARLIEST = '2026-11-30';
const TTL_MS = 15 * 60e3;
const cache = new Map<string, { at: number; body: unknown }>();
const sb = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || '', process.env.SUPABASE_SERVICE_ROLE_KEY || '');
type Row = Record<string, unknown>;
const nn = (v: unknown) => (v == null || !isFinite(Number(v)) ? 0 : Number(v));
const rd = (v: number) => Math.round(v * 100) / 100;
const daysOf = (a: string, b: string) => { const r: string[] = []; for (let t = Date.parse(a); t <= Date.parse(b); t += 864e5) r.push(new Date(t).toISOString().slice(0, 10)); return r; };

// Short periods: replace the by-first-seen numbers with Amazon's own per-day split, in ILS.
async function splitByDay(db: SupabaseClient, src: { markets?: Row[]; campaigns?: Row[] }, ag: Row[], from: string, to: string) {
  const [rows, pm, fx] = await Promise.all([tagDays(db, from, to),
    db.from('pulse_markets').select('market,amazon_program,currency').eq('active', true), db.from('pulse_fx').select('currency,to_ils')]);
  if (pm.error || fx.error) throw new Error('markets');
  const tags = Array.from(new Set(rows.map(r => r.tag_id))), camp = new Map<string, string>();
  for (let i = 0; i < tags.length; i += 200) {
    const { data, error } = await db.from('tag_pool').select('tag_id,campaign_id').eq('tag_type', 'gcmp').in('tag_id', tags.slice(i, i + 200));
    if (error) throw new Error('tags');
    for (const t of data ?? []) if (t.campaign_id != null) camp.set(t.tag_id, String(t.campaign_id));
  }
  const rate = new Map((fx.data ?? []).map(f => [f.currency as string, nn(f.to_ils)]));
  const days = daysOf(from, to), by = new Map<string, { ils: number; items: number; market: string }>();
  const markets = (pm.data ?? []).map(m => {
    const mine = rows.filter(r => r.program === m.amazon_program), k = rate.get(m.currency) ?? 0;
    const read = new Set(mine.map(r => r.local_date)), s = { tag: 0, other: 0, old: 0, total: 0 };
    let read_at: string | null = null;
    for (const r of mine) {
      const v = nn(r.revenue) * k, cid = camp.get(r.tag_id);
      s.total += v;
      if (r.read_at && (!read_at || r.read_at > read_at)) read_at = r.read_at;
      if (cid) { const c = by.get(cid) ?? { ils: 0, items: 0, market: m.market }; c.ils += v; c.items += nn(r.items); by.set(cid, c); s.tag += v; }
      else if (/^others?$/i.test(r.tag_id)) s.other += v; else s.old += v;
    }
    const was = (src.markets ?? []).find(x => x.market === m.market);
    return { market: m.market, total: rd(s.total), exact: 0, upto_only: 0, nl_no_id: 0, nl_unmatched: 0, nl_static: 0, nl_unreconciled: 0,
      not_linked: rd(s.other + s.old), campaign_tags_on: was?.campaign_tags_on ?? s.tag > 0, tag_exact: rd(s.tag),
      split: 'day', other: rd(s.other), old_tags: rd(s.old), missing: days.filter(d => !read.has(d)), read_at };
  });
  const before = new Map((src.campaigns ?? []).map(c => [String(c.campaign_id), nn(c.tag_exact)]));
  const campaigns: Row[] = (src.campaigns ?? []).map(c => { const d = by.get(String(c.campaign_id));
    return { ...c, exact: 0, upto: 0, exact_items: 0, upto_only_items: 0, tag_exact: rd(d?.ils ?? 0), tag_items: d?.items ?? 0 }; });
  by.forEach((d, id) => { if (!before.has(id)) campaigns.push({ campaign_id: id, campaign_market: null, campaign_name: null, exact: 0, upto: 0, exact_items: 0,
    upto_only_items: 0, tag_markets: [], tag_on: true, tag_market: d.market, tag_exact: rd(d.ils), tag_items: d.items }); });
  // the ad-group estimate splits the campaign's number: keep its shares, on the corrected campaign number
  const adgroups = ag.flatMap(a => { const b = before.get(String(a.campaign_id)) ?? 0, d = by.get(String(a.campaign_id))?.ils ?? 0;
    return b > 0 && d > 0 ? [{ ...a, estimate: rd(nn(a.estimate) * d / b) }] : []; });
  return { markets, campaigns, adgroups };
}
const isDay = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));

export async function GET(request: NextRequest) {
  const denied = adminAuthError(request, 'admin/markets/campaign-orders');
  if (denied) return denied;
  const q = request.nextUrl.searchParams;
  const to = q.get('to'), from0 = q.get('from');
  if (!isDay(from0) || !isDay(to) || from0 > to) return NextResponse.json({ error: 'from/to: YYYY-MM-DD, from ≤ to' }, { status: 400 });
  if (Date.parse(to) - Date.parse(from0) > 92 * 86400e3) return NextResponse.json({ error: 'At most 92 days' }, { status: 400 });
  if (to < EARLIEST) return NextResponse.json({ from: from0, to, earliest: EARLIEST, clamped: true, markets: [], campaigns: [] });
  const from = from0 < EARLIEST ? EARLIEST : from0;

  const key = `${from}|${to}`, hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return NextResponse.json(hit.body, { headers: { 'Cache-Control': 'no-store' } });

  const db = sb();
  const { data, error } = await db.rpc('pulse_campaign_orders', { d0: from, d1: to });
  if (error) return NextResponse.json({ error: 'Read failed' }, { status: 500 });
  // owner 12-15: say plainly when the by-tag orders behind this view are old (newest reconciled order read)
  const { data: last } = await db.from('amazon_purchase_attributions').select('scraped_at').order('scraped_at', { ascending: false }).limit(1);
  // 12-18: ad-group ESTIMATE for campaigns with their own tag (fn added 12-18; absent before that migration -> [])
  const { data: ag } = await db.rpc('pulse_adgroup_estimate', { d0: from, d1: to });
  let fix: object = {};
  if (Date.parse(to) - Date.parse(from) < SHORT_DAYS * 864e5) {
    try { fix = await splitByDay(db, data as { markets?: Row[]; campaigns?: Row[] }, Array.isArray(ag) ? ag : [], from, to); }
    catch { return NextResponse.json({ error: 'Read failed' }, { status: 500 }); }
  }
  const body = { ...(data as object), earliest: EARLIEST, clamped: from !== from0, generated_at: new Date().toISOString(),
    data_until: last?.[0]?.scraped_at ?? null, adgroups: Array.isArray(ag) ? ag : [], ...fix };
  cache.set(key, { at: Date.now(), body });
  if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
}
