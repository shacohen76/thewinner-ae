// ============================================
// Admin Market Pulse — per-campaign Amazon orders  /api/admin/markets/campaign-orders?from=YYYY-MM-DD&to=YYYY-MM-DD
// (2026-12-15, MP2; method by PS 17, owner "Yes, approve it" 12-14)
// ============================================
// READ-ONLY. Calls the STABLE Supabase function pulse_campaign_orders(d0, d1) (service role only), which returns ₪ per
// campaign: Exact (the order's visitor pool held only this campaign) and Up to (Exact + every order this campaign
// may have brought). Up to values overlap between campaigns: never add them up. Per market: one Not linked total
// (no campaign id / unmatched / organic tags / not yet reconciled). Day = Amazon report date; earliest 2026-11-30
// (campaign ids in click_log are live since 11-27). The reconciler's single pick is never shown per campaign.
// ============================================

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { adminAuthError } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const EARLIEST = '2026-11-30';
const TTL_MS = 15 * 60e3;
const cache = new Map<string, { at: number; body: unknown }>();
const sb = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || '', process.env.SUPABASE_SERVICE_ROLE_KEY || '');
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
  const body = { ...(data as object), earliest: EARLIEST, clamped: from !== from0, generated_at: new Date().toISOString(),
    data_until: last?.[0]?.scraped_at ?? null, adgroups: Array.isArray(ag) ? ag : [] };
  cache.set(key, { at: Date.now(), body });
  if (cache.size > 200) cache.delete(cache.keys().next().value as string);
  return NextResponse.json(body, { headers: { 'Cache-Control': 'no-store' } });
}
