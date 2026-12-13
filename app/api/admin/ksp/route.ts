// ============================================
// Admin KSP Pulse API — /api/admin/ksp
// ============================================
// Created: 2026-12-13 (KSP Pulse panel). Owner: "GADS ACCOUNT <> EARNING ACCOUNT, daily/monthly/hourly, keep it simple".
// One read: Postgres function `admin_ksp_pulse(p_view, p_from, p_to)` (service role only) over table ksp_pulse_hourly,
// written by the worker job KSP_AFF/ksp_pulse/ksp_pulse_job.py (Google Ads 950-245-9364 + KSP `purchases`).
// GROUP BY in the database; no raw rows reach the browser. Same auth as the Markets tab (x-admin-key header).
// ============================================

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { adminAuthError } from '@/lib/admin-auth';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: NextRequest) {
  const denied = adminAuthError(request, 'admin/ksp');
  if (denied) return denied;

  const sp = request.nextUrl.searchParams;
  const view = ['hour', 'day', 'month'].includes(sp.get('view') ?? '') ? sp.get('view')! : 'day';
  const from = sp.get('from') ?? '', to = sp.get('to') ?? '';
  if (!ISO.test(from) || !ISO.test(to) || from > to) {
    return NextResponse.json({ error: 'from / to must be YYYY-MM-DD' }, { status: 400 });
  }
  // at most ~14 months per read
  if (Date.parse(to) - Date.parse(from) > 430 * 864e5) {
    return NextResponse.json({ error: 'Range too long' }, { status: 400 });
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey);
  const { data, error } = await supabase.rpc('admin_ksp_pulse', { p_view: view, p_from: from, p_to: to });
  if (error) {
    console.error('[admin/ksp] admin_ksp_pulse failed:', error.message);
    return NextResponse.json({ error: 'KSP pulse read failed' }, { status: 500 });
  }
  return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
}
