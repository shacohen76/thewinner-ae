// ============================================
// Admin Market Pulse — SPC income (Amazon Sponsored Products for Creators)
// /api/admin/markets/spc   (2026-12-25, MP2)  READ-ONLY
//
// LOCAL PREVIEW: the readings come from a JSON file (PULSE_SPC_FILE, .env.development.local). The Supabase table + worker
// job come after the owner's OK on the look and Manager's approval. Without the file: null, and the panel shows no SPC.
// Which campaign a tag belongs to always comes live from tag_pool (gcmp).
// ============================================

import { readFile } from 'fs/promises';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { adminAuthError } from '@/lib/admin-auth';
import { buildSpc, type SpcRaw } from '@/app/[locale]/admin/tracking/spc';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request: NextRequest) {
  const denied = adminAuthError(request, 'admin/markets/spc');
  if (denied) return denied;
  const none = () => NextResponse.json(null, { headers: { 'Cache-Control': 'no-store' } });
  const file = process.env.NODE_ENV === 'development' ? process.env.PULSE_SPC_FILE : undefined;
  if (!file) return none();
  try {
    const raw: SpcRaw = JSON.parse(await readFile(file, 'utf8'));
    const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || '', process.env.SUPABASE_SERVICE_ROLE_KEY || '');
    const { data, error } = await sb.from('tag_pool').select('tag_id,campaign_id').eq('tag_type', 'gcmp').order('tag_id').limit(1000);
    if (error || !data || data.length >= 1000) throw new Error(error?.message ?? 'campaign tags not complete');
    return NextResponse.json(buildSpc(raw, data), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[admin/markets/spc] read failed:', (e as Error).message);
    return none();
  }
}
