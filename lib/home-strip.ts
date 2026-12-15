// ============================================
// home-strip.ts — homepage events strip ("Coming up": Black Friday, Christmas, Ramadan …)
// ============================================
// HOME 2, 2026-11-29 (owner: "running strip for upcoming sales/events, text controlled in
// Supabase — code once"). One strip per LANGUAGE (the home is one copy per language).
//
// COST GUARD: read ONLY while the home page is (re)generated — the home is ISR with
// revalidate 86400, so ≤ 1 small read per locale per site per day (≤ 22/day). 0 DB calls per
// visitor. No unstable_cache here (a shorter cache revalidate would cut the page's ISR
// lifetime — see VERCEL_COST_ISR_v1_0.md §9).
//
// CONTENT GUARD (owner rules): a line is DROPPED if it names Amazon / Prime / Prime Day, a
// price, a currency, a "%" or "N off" — in any language. The same rule is a CHECK constraint
// on the table (db/migrations/2026-11-29_home_strip_items.sql), so a bad row can't even be
// saved. href must be our own internal page.
//
// Table missing / read error → the committed fallback (lib/home-strip.fallback.json, which is
// also the seed source). 0 live rows for a locale → no strip.
// ============================================

import { supabase } from './supabase';
import fallback from './home-strip.fallback.json';

export interface StripRow {
  locale: string;
  emoji?: string | null;
  text: string;
  href: string;
  start_date: string; // YYYY-MM-DD, inclusive, in tz
  end_date: string; // YYYY-MM-DD, inclusive, in tz
  tz: string;
  sort_order: number;
}

export interface StripItem {
  emoji: string;
  text: string;
  href: string;
}

const MAX_ITEMS = 4;

// Keep in sync with the CHECK constraint home_strip_items_text_clean (same alternatives).
const BANNED: RegExp[] = [
  /\bprime\b/i,
  /amazon/i,
  /أمازون|امازون|برايم/,
  /アマゾン|プライム/,
  /[$€£¥₹﷼%٪％]/,
  /\b(aed|sar|usd|eur|gbp|jpy|dhs?|riyals?|dirhams?)\b/i,
  /درهم|ريال|ر\.س|د\.إ/,
  /[0-9][0-9,.]*\s*円/,
  /[0-9]+\s*(off|خصم|オフ|引)/i,
  /خصم\s*[0-9]/,
];

const HREF_OK = /^\/(best|category|blog)\/[a-z0-9][a-z0-9/_-]*$/;
const DATE_OK = /^\d{4}-\d{2}-\d{2}$/;

export function isCleanStripText(text: string): boolean {
  return !BANNED.some((re) => re.test(text));
}

/** Today's date (YYYY-MM-DD) in an IANA time zone; bad tz → UTC. */
function todayIn(tz: string, now: Date): string {
  try {
    // en-CA formats as YYYY-MM-DD.
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

/** Pure: live, clean rows for one locale, in order, capped. */
export function pickLive(rows: StripRow[], locale: string, now: Date): StripItem[] {
  return rows
    .filter((r) => r.locale === locale)
    .filter((r) => typeof r.text === 'string' && r.text.trim().length > 0 && isCleanStripText(r.text))
    .filter((r) => HREF_OK.test(r.href) && DATE_OK.test(r.start_date) && DATE_OK.test(r.end_date))
    .filter((r) => {
      const today = todayIn(r.tz || 'UTC', now);
      return r.start_date <= today && today <= r.end_date;
    })
    .sort((a, b) => (a.sort_order ?? 100) - (b.sort_order ?? 100))
    .slice(0, MAX_ITEMS)
    .map((r) => ({ emoji: r.emoji || '', text: r.text.trim(), href: r.href }));
}

/** Called from the home page render only (ISR, once a day per locale). */
export async function getStripItems(locale: string): Promise<StripItem[]> {
  const now = new Date();
  try {
    // Small window around today (tz offsets ≤ 1 day) keeps the read tiny.
    const lo = new Date(now.getTime() - 86400000).toISOString().slice(0, 10);
    const hi = new Date(now.getTime() + 86400000).toISOString().slice(0, 10);
    const { data, error } = await supabase
      .from('home_strip_items')
      .select('locale, emoji, text, href, start_date, end_date, tz, sort_order')
      .eq('locale', locale)
      .eq('active', true)
      .lte('start_date', hi)
      .gte('end_date', lo)
      .order('sort_order', { ascending: true })
      .limit(20);
    if (error) throw error;
    return pickLive((data || []) as StripRow[], locale, now);
  } catch (e) {
    console.warn('[home-strip] DB read failed, using fallback:', (e as { message?: string })?.message || e);
    return pickLive((fallback.rows || []) as StripRow[], locale, now);
  }
}
