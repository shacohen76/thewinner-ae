// ============================================
// Admin Market Pulse — one campaign's credited Amazon revenue by CLICK time in its Google Ads ACCOUNT zone
// /api/admin/markets/campaign-revenue?customer=&campaign=&from=YYYY-MM-DD&to=YYYY-MM-DD   (2026-12-18, MP2)
// READ-ONLY: Supabase fn pulse_campaign_revenue_by_click (service role only). Owner 12-18 (via PS 17 §2c): the revenue day
// is the credited click's day in the same zone as the cost day (Global account 4126279039 = Asia/Jerusalem).
// ============================================

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { adminAuthError } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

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
  const { data, error } = await sb.rpc('pulse_campaign_revenue_by_click', { p_customer: customer, p_campaign: campaign, d0: from, d1: to });
  if (error) return NextResponse.json(null, { headers: { 'Cache-Control': 'no-store' } });   // before the 12-18 migration
  return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
}
