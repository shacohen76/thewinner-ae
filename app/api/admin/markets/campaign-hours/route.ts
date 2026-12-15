// ============================================
// Admin Market Pulse — one campaign's hours  /api/admin/markets/campaign-hours?customer=&campaign=&date=YYYY-MM-DD
// (2026-12-15, MP2; owner: "the camps by hour only show the day total"). READ-ONLY: Supabase function
// pulse_campaign_hours(p_customer, p_campaign, d0, d1) (service role only) over pulse_campaign_hourly (job v1.8).
// ============================================

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { adminAuthError } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request: NextRequest) {
  const denied = adminAuthError(request, 'admin/markets/campaign-hours');
  if (denied) return denied;
  const q = request.nextUrl.searchParams;
  const customer = q.get('customer') ?? '', campaign = q.get('campaign') ?? '', day = q.get('date') ?? '';
  if (!/^\d{6,12}$/.test(customer) || !/^\d{6,15}$/.test(campaign) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    return NextResponse.json({ error: 'customer, campaign (digits) and date (YYYY-MM-DD) needed' }, { status: 400 });
  }
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || '', process.env.SUPABASE_SERVICE_ROLE_KEY || '');
  const { data, error } = await sb.rpc('pulse_campaign_hours', { p_customer: customer, p_campaign: campaign, d0: day, d1: day });
  if (error) return NextResponse.json([], { headers: { 'Cache-Control': 'no-store' } });   // before the v1.8 migration: no hours yet
  return NextResponse.json(data ?? [], { headers: { 'Cache-Control': 'no-store' } });
}
