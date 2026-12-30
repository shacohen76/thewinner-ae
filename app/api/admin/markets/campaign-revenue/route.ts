// ============================================
// Admin Market Pulse — one campaign's Amazon revenue on its OWN campaign tag
// /api/admin/markets/campaign-revenue?customer=&campaign=&from=YYYY-MM-DD&to=YYYY-MM-DD   (2026-12-18, MP2)
// READ-ONLY (service role). `customer` only sets the clock for the hours (the market's own account = market time).
//
// v2 (2026-12-24, owner "the commission is wrong"): an order is spread over every visit that could have placed it, up to
// days before the order. v1 counted only the shares whose CLICK fell inside the period, so a campaign with ₪522 of orders
// on 23/12 showed ₪20. Now both parts use the orders Amazon REPORTED in the period:
//   days  = Amazon's report per day for the tag (exact; adds up to the campaign list)
//   hours = one-day view only: the shares whose click was on that day, by click hour. The panel shows the rest
//           (clicks of earlier days) as one line, so the table's total is always Amazon's number.
// 2026-12-27: up to 7 days, a day's number is Amazon's by-tag report of that day itself (see tag-days.ts), not the day a
// sale first showed. If the click-hour shares add up to more than that number they are left out (they use the old dating).
// Money is in ₪ (pulse_fx). On a read error: null (the panel shows —).
// ============================================

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { adminAuthError } from '@/lib/admin-auth';
import { SHORT_DAYS, tagDays } from '../tag-days';
import { hourlyTagAdds } from '../hourly-tags';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const r2 = (v: number) => Math.round(v * 100) / 100;

export async function GET(request: NextRequest) {
  const denied = adminAuthError(request, 'admin/markets/campaign-revenue');
  if (denied) return denied;
  const q = request.nextUrl.searchParams;
  const customer = q.get('customer') ?? '', campaign = q.get('campaign') ?? '', from = q.get('from') ?? '', to = q.get('to') ?? '';
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!/^\d{6,12}$/.test(customer) || !/^\d{6,15}$/.test(campaign) || !day.test(from) || !day.test(to) || from > to) {
    return NextResponse.json({ error: 'customer, campaign (digits), from, to (YYYY-MM-DD) needed' }, { status: 400 });
  }
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || '', process.env.SUPABASE_SERVICE_ROLE_KEY || '');
  try {
    return NextResponse.json(await read(sb, customer, campaign, from, to), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[admin/markets/campaign-revenue] read failed:', (e as Error).message);
    return NextResponse.json(null, { headers: { 'Cache-Control': 'no-store' } });
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function read(sb: any, customer: string, campaign: string, from: string, to: string) {
  const must = <T,>(r: { data: T | null; error: { message: string } | null }): T => { if (r.error || r.data == null) throw new Error(r.error?.message ?? 'no data'); return r.data; };
  // PostgREST caps a read at 1000 rows: page with a stable order
  const all = async <T,>(page: (a: number, b: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) => {
    const out: T[] = [];
    for (let i = 0; ; i += 1000) { const p = must<T[]>(await page(i, i + 999)); out.push(...p); if (p.length < 1000) return out; }
  };
  const acct = must<{ time_zone: string | null }[]>(await sb.from('pulse_accounts').select('time_zone').eq('customer_id', customer).limit(1));
  const tz = acct[0]?.time_zone || 'UTC';
  const tags = must<{ tag_id: string; program: string }[]>(await sb.from('tag_pool').select('tag_id,program').eq('tag_type', 'gcmp').eq('campaign_id', campaign));
  if (!tags.length) return { time_zone: tz, days: [], hours: [] };
  const ids = tags.map(t => t.tag_id);
  const mk = must<{ amazon_program: string; currency: string }[]>(await sb.from('pulse_markets').select('amazon_program,currency').in('amazon_program', tags.map(t => t.program)));
  const fx = must<{ currency: string; to_ils: number }[]>(await sb.from('pulse_fx').select('currency,to_ils').in('currency', mk.map(m => m.currency)));
  const rate = new Map(tags.map(t => [t.tag_id, Number(fx.find(f => f.currency === mk.find(m => m.amazon_program === t.program)?.currency)?.to_ils ?? 0)]));

  type Delta = { date: string; tag_id: string; delta_items_ordered: number | null; delta_ordered_revenue: number | null };
  const short = Date.parse(to) - Date.parse(from) < SHORT_DAYS * 864e5;
  const split = short ? await tagDays(sb, from, to) : [];
  const deltas: Delta[] = short      // + the hourly report's newer orders, the same as in the campaign list
    ? [...split, ...(await hourlyTagAdds(sb, split, from, to))].filter(r => ids.includes(r.tag_id)).map(r => ({ date: r.local_date, tag_id: r.tag_id, delta_items_ordered: r.items, delta_ordered_revenue: r.revenue }))
    : await all<Delta>((a, b) => sb.from('amazon_purchase_deltas').select('date,tag_id,delta_items_ordered,delta_ordered_revenue')
    .in('tag_id', ids).gte('date', from).lte('date', to).order('date').order('scraped_at').order('tag_id').range(a, b));
  const days = new Map<string, { revenue: number; items: number }>();
  for (const d of deltas) {
    const r = days.get(d.date) ?? { revenue: 0, items: 0 };
    r.revenue += Number(d.delta_ordered_revenue ?? 0) * (rate.get(d.tag_id) ?? 0); r.items += Number(d.delta_items_ordered ?? 0);
    days.set(d.date, r);
  }

  const hours = new Map<number, number>();
  if (from === to) {
    type Share = { tag_id: string; session_id: string; attributed_value: number | null };
    const shares = await all<Share>((a, b) => sb.from('amazon_purchase_attributions').select('tag_id,session_id,attributed_value')
      .in('tag_id', ids).eq('order_date', from).not('session_id', 'is', null).order('scraped_at').order('tag_id').order('seq').range(a, b));
    const sess = Array.from(new Set(shares.map(s => s.session_id))), at = new Map<string, string>();
    for (let i = 0; i < sess.length; i += 100) {      // session_id is click_log's primary key: one click per share
      must<{ session_id: string; created_at: string }[]>(await sb.from('click_log').select('session_id,created_at').in('session_id', sess.slice(i, i + 100)))
        .forEach(c => at.set(c.session_id, c.created_at));
    }
    const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' });
    for (const s of shares) {
      const c = at.get(s.session_id); if (!c) continue;
      const p = Object.fromEntries(f.formatToParts(new Date(c)).map(x => [x.type, x.value]));
      if (`${p.year}-${p.month}-${p.day}` !== from) continue;       // an earlier day's visit: part of the "earlier visits" line
      hours.set(+p.hour, (hours.get(+p.hour) ?? 0) + Number(s.attributed_value ?? 0) * (rate.get(s.tag_id) ?? 0));
    }
  }
  const dayTot = Array.from(days.values()).reduce((x, r) => x + r.revenue, 0), hourTot = Array.from(hours.values()).reduce((x, v) => x + v, 0);
  if (short && hourTot > dayTot + 0.5) hours.clear();
  return {
    time_zone: tz,
    days: Array.from(days.entries()).sort().map(([local_date, r]) => ({ local_date, revenue: r2(r.revenue), items: r.items })),
    hours: Array.from(hours.entries()).sort((a, b) => a[0] - b[0]).map(([local_hour, v]) => ({ local_date: from, local_hour, revenue: r2(v) })),
  };
}
