// Amazon's by-tag sales report read ONE DAY AT A TIME (table pulse_tag_daily; 2026-12-27, MP2).
// Per day: all tags + Amazon's own "Other" row = Amazon's total for that day (checked AE 24-26/12, UK 25-26/12).
// The same tag report covers main and Global campaigns, so both are on the market's own Amazon day.
import { readFile } from 'fs/promises';
import type { SupabaseClient } from '@supabase/supabase-js';

export const SHORT_DAYS = 7;      // periods up to this many days use the per-day reads; longer ones the month-to-date report
export interface TagDay { program: string; local_date: string; tag_id: string; items: number; revenue: number; read_at?: string }

export async function tagDays(db: SupabaseClient, from: string, to: string): Promise<TagDay[]> {
  // local preview only: day reads from a file, so nothing has to be written to Supabase before the owner's OK
  if (process.env.NODE_ENV === 'development' && process.env.PULSE_TAGDAY_FILE)
    return (JSON.parse(await readFile(process.env.PULSE_TAGDAY_FILE, 'utf8')).rows as TagDay[]).filter(r => r.local_date >= from && r.local_date <= to);
  const out: TagDay[] = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await db.from('pulse_tag_daily').select('program,local_date,tag_id,items,revenue,read_at')
      .gte('local_date', from).lte('local_date', to).order('program').order('local_date').order('tag_id').range(i, i + 999);
    if (error || !data) return [];           // not read = every day "not split yet", never a guessed split
    out.push(...(data as TagDay[]));
    if (data.length < 1000) return out;
  }
}
