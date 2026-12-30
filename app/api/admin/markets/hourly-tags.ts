// Campaign orders from Amazon's HOURLY by-tag report (2026-12-30, MP2; owner: "Yes, every hour", then "Yes, build it": the hourly read is the
// main campaign number, on the right day; the one-day read corrects it).
// One campaign = one tag, so a new order on the tag is that campaign's order. The hourly report is month-to-date: it says WHICH tag grew
// (amazon_purchase_deltas), not on which day. The day comes from the country total by hour (pulse_hourly, Amazon's by-date report):
//  - today gets at most what the country total of today already had when the tag was read; the rest belongs to the day before.
// Then per day: one-day read (tag-days.ts) + rises after it. A campaign Amazon hides in the day view (seen: never fewer than 4 items on a
// tag) keeps its hourly orders, taken out of "Other".
// NOT counted:
//  - a tag's first orders of the month: Amazon shows its whole month at once. On the 1st the month IS the day, so there it counts.
//  - what does not fit in Amazon's own total for the day (items and money), counted from the oldest rise on.
//  - rows of the previous month's report, and rows whose tag is not a campaign tag (e.g. a date instead of a tag).
import type { SupabaseClient } from '@supabase/supabase-js';
import type { TagDay } from './tag-days';

// the clock of Amazon's report day per store (not the Google Ads account's clock)
const STORE_TZ: Record<string, string> = { ae: 'Asia/Dubai', sa: 'Asia/Riyadh', jp: 'Asia/Tokyo', us: 'America/Los_Angeles', ca: 'America/Los_Angeles',
  uk: 'Europe/London', ie: 'Europe/Dublin', de: 'Europe/Berlin', fr: 'Europe/Paris', it: 'Europe/Rome', es: 'Europe/Madrid', nl: 'Europe/Amsterdam',
  be: 'Europe/Brussels', se: 'Europe/Stockholm', pl: 'Europe/Warsaw', au: 'Australia/Sydney', sg: 'Asia/Singapore', br: 'America/Sao_Paulo' };
const fmt = new Map<string, Intl.DateTimeFormat>();
export const storeDay = (program: string, at: string | number) => {
  const tz = STORE_TZ[program] ?? 'UTC';
  if (!fmt.has(tz)) fmt.set(tz, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }));
  return fmt.get(tz)!.format(new Date(at));
};

export interface Rise { program: string; tag_id: string; at: string; items: number; revenue: number; month: string }   // one tag's new orders in one hourly read
export interface DayTotal { program: string; local_date: string; items: number; revenue: number }                       // Amazon's total for the store's day
export interface Seen { program: string; local_date: string; from: number; items: number; revenue: number }             // part of a day's total, known from this moment
export interface HourlyAdd { program: string; local_date: string; tag_id: string; items: number; revenue: number; at: string;
  kept_items: number; kept: number }                                      // kept = the part the one-day read hides in "Other"
const ms = (s: string) => Date.parse(s);
const prevDay = (d: string) => new Date(Date.parse(d) - 864e5).toISOString().slice(0, 10);
const HIDE_BELOW = 4;                                                     // smallest number of items ever seen on a tag in a one-day read

/** Pure rule 1: which store day each rise belongs to. A rise can be split over two days. */
export function dayOfRises(rises: Rise[], totals: DayTotal[], seen: Seen[]): (Rise & { day: string })[] {
  const out: (Rise & { day: string })[] = [], used = new Map<string, { i: number; r: number }>();
  const use = (k: string) => { if (!used.has(k)) used.set(k, { i: 0, r: 0 }); return used.get(k)!; };
  for (const r of [...rises].filter(x => x.items > 0 || x.revenue > 0).sort((a, b) => ms(a.at) - ms(b.at))) {
    const D = storeDay(r.program, r.at), Y = prevDay(D), uD = use(r.program + D), uY = use(r.program + Y);
    if (D.slice(0, 7) !== r.month) continue;                              // the previous month's report
    const cap = seen.filter(c => c.program === r.program && c.local_date === D && c.from <= ms(r.at)).reduce((a, c) => ({ i: a.i + c.items, r: a.r + c.revenue }), { i: 0, r: 0 });
    const tY = totals.find(t => t.program === r.program && t.local_date === Y);
    let iY = 0, rY = 0;
    if (!D.endsWith('-01') && tY) {
      iY = Math.min(Math.max(0, r.items - Math.max(0, cap.i - uD.i)), Math.max(0, tY.items - uY.i));
      rY = r.items > 0 ? (iY === r.items ? r.revenue : iY ? Math.max(r.revenue - Math.max(0, cap.r - uD.r), 0) : 0) : cap.r - uD.r < r.revenue - 0.01 ? r.revenue : 0;
    }
    if (iY || rY) { out.push({ ...r, items: iY, revenue: rY, day: Y }); uY.i += iY; uY.r += rY; }
    if (r.items - iY || r.revenue - rY > 0.004) { out.push({ ...r, items: r.items - iY, revenue: r.revenue - rY, day: D }); uD.i += r.items - iY; uD.r += r.revenue - rY; }
  }
  return out;
}

/** Pure rule 2: what to add to the one-day reads. `known(tag, month, at)`: did the month's report already show orders on this tag before `at`? */
export function hourlyAdds(split: TagDay[], rises: Rise[], totals: DayTotal[], seen: Seen[], known: (tag: string, month: string, at: string) => boolean): HourlyAdd[] {
  const out: HourlyAdd[] = [], all = dayOfRises(rises, totals, seen);
  for (const T of totals) {
    const { program, local_date: day } = T, month = day.slice(0, 7);
    const s = split.filter(r => r.program === program && r.local_date === day);
    const read = Math.max(0, ...s.map(r => (r.read_at ? ms(r.read_at) : 0)));
    const mine = all.filter(r => r.program === program && r.day === day);
    const sum = (l: { items: number; revenue: number }[]) => ({ i: l.reduce((a, r) => a + Number(r.items), 0), r: l.reduce((a, r) => a + Number(r.revenue), 0) });
    const have = sum(s), other = sum(s.filter(r => /^others?$/i.test(r.tag_id)));
    // room = Amazon's total now, less what the one-day read already gave to a tag. A sale can come out of "Other" too.
    const room = { i: Math.max(T.items, have.i) - have.i + other.i, r: Math.max(T.revenue, have.r) - have.r + other.r };
    const by = new Map<string, HourlyAdd>(), slack = new Map<string, { i: number; r: number }>();
    for (const r of mine) {
      if (!day.endsWith('-01') && !known(r.tag_id, month, r.at)) continue;
      const old = ms(r.at) <= read, inSplit = sum(s.filter(x => x.tag_id === r.tag_id)), before = sum(mine.filter(x => x.tag_id === r.tag_id && ms(x.at) <= read));
      if (old && (inSplit.i > 0 || before.i >= HIDE_BELOW)) continue;      // the one-day read has it, or would have shown it
      // sales the one-day read had and the hourly report did not have yet: the next rise brings them again, so take them off
      if (!slack.has(r.tag_id)) slack.set(r.tag_id, { i: Math.max(0, inSplit.i - before.i), r: Math.max(0, inSplit.r - before.r) });
      const k = slack.get(r.tag_id)!, i = Math.max(0, r.items - k.i), v = Math.max(0, r.revenue - k.r);
      k.i = Math.max(0, k.i - r.items); k.r = Math.max(0, k.r - r.revenue);
      if (v < 0.005 && !i) continue;
      if (i > room.i || v > room.r + 0.01) break;                         // does not fit: from here on wait for the next reads
      room.i -= i; room.r -= v;
      const h = by.get(r.tag_id) ?? { program, local_date: day, tag_id: r.tag_id, items: 0, revenue: 0, at: r.at, kept_items: 0, kept: 0 };
      h.items += i; h.revenue += v; h.at = r.at; if (old) { h.kept_items += i; h.kept += v; } by.set(r.tag_id, h);
    }
    out.push(...Array.from(by.values()));
  }
  return out;
}

/** The moment an account-clock hour of the panel's hourly table is over (its Amazon reading is then known). Hour 0 also holds readings made before the account's midnight. */
export function seenFrom(program: string, tz: string, day: string, hour: number): number {
  const t = Date.parse(`${day}T00:00:00Z`) + hour * 36e5;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(t)).map(x => [x.type, x.value]));
  const start = t - (Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) - t);
  return hour === 0 && storeDay(program, start - 36e5) === day ? 0 : start + 36e5;
}

/** 2026-12-30 (owner: "Why it's not shown"): the newest by-tag read of each store that is already in the database. The importer saves a row
 *  for each campaign tag of a read, also with no new orders (seen 30/12), so this is the time of our last read the panel can use. Read error = none. */
export async function lastTagReads(db: SupabaseClient, programs: string[], now = Date.now()): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const { data, error } = await db.from('tag_pool').select('tag_id,program').eq('tag_type', 'gcmp').in('program', programs);
    if (error || !data) return out;
    await Promise.all(programs.map(async p => {
      const t = data.filter(x => x.program === p).map(x => x.tag_id as string);
      if (!t.length) return;
      const r = await db.from('amazon_purchase_deltas').select('scraped_at').in('tag_id', t).gte('scraped_at', new Date(now - 3 * 864e5).toISOString())
        .order('scraped_at', { ascending: false }).limit(1);
      if (!r.error && r.data?.[0]) out.set(p, r.data[0].scraped_at as string);
    }));
  } catch { /* no time = the panel says nothing about it */ }
  return out;
}

/** Reads what the rules need for from…to. Any read error = no hourly numbers, never a guess. */
export async function hourlyTagAdds(db: SupabaseClient, split: TagDay[], from: string, to: string, now = Date.now()): Promise<HourlyAdd[]> {
  try {
    const plus = (d: string, n: number) => new Date(Date.parse(d) + n * 864e5).toISOString();
    if (from > plus(new Date(now).toISOString().slice(0, 10), 1).slice(0, 10)) return [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const all = async <T,>(q: () => any): Promise<T[]> => { const o: T[] = [];
      for (let i = 0; ; i += 1000) { const { data, error } = await q().range(i, i + 999); if (error || !data) throw new Error('read'); o.push(...data); if (data.length < 1000) return o; } };
    type D = { tag_id: string; scraped_at: string; delta_items_ordered: number | null; delta_ordered_revenue: number | null; source_file: string | null };
    const SOLD = 'delta_items_ordered.gt.0,delta_ordered_revenue.gt.0';
    // one store day before "from" (its late orders come first) up to the end of the day after "to"
    const [rows, pm, pa, st, ph] = await Promise.all([
      all<D>(() => db.from('amazon_purchase_deltas').select('tag_id,scraped_at,delta_items_ordered,delta_ordered_revenue,source_file').or(SOLD)
        .gte('scraped_at', plus(from, -1.5)).lt('scraped_at', plus(to, 2.5)).order('scraped_at').order('tag_id')),
      all<{ market: string; amazon_program: string; overrides: { time_zone?: string } | null }>(() => db.from('pulse_markets').select('market,amazon_program,overrides').eq('active', true).order('market')),
      all<{ market: string | null; time_zone: string | null }>(() => db.from('pulse_accounts').select('market,time_zone').not('market', 'is', null).order('customer_id')),
      all<{ market: string; amz_today_date: string | null; amz_today_items: number | null; amz_today_revenue: number | null }>(() => db.from('pulse_status').select('market,amz_today_date,amz_today_items,amz_today_revenue').order('market')),
      all<{ market: string; local_date: string; local_hour: number; amz_items: number | null; amz_revenue: number | null }>(() => db.from('pulse_hourly').select('market,local_date,local_hour,amz_items,amz_revenue')
        .gte('local_date', plus(from, -2).slice(0, 10)).lte('local_date', plus(to, 1).slice(0, 10)).gt('amz_revenue', 0).order('market').order('local_date').order('local_hour'))]);
    const tags = Array.from(new Set(rows.map(r => r.tag_id))), prog = new Map<string, string>();
    for (let i = 0; i < tags.length; i += 200) {
      const { data, error } = await db.from('tag_pool').select('tag_id,program').eq('tag_type', 'gcmp').in('tag_id', tags.slice(i, i + 200));
      if (error) return [];
      for (const t of data ?? []) prog.set(t.tag_id, t.program);
    }
    const rises: Rise[] = rows.flatMap(r => { const p = prog.get(r.tag_id), m = /_mtd_(\d{4}-\d{2})_/.exec(r.source_file ?? '')?.[1];
      return p && m ? [{ program: p, tag_id: r.tag_id, at: r.scraped_at, month: m, items: Number(r.delta_items_ordered ?? 0), revenue: Number(r.delta_ordered_revenue ?? 0) }] : []; });
    if (!rises.length) return [];

    // Amazon's total per store day and by hour: the panel's own market numbers (today = the newest reading)
    const seen: Seen[] = [], totals: DayTotal[] = [];
    for (const m of pm) {
      const p = m.amazon_program, tz = pa.find(a => a.market === m.market)?.time_zone || m.overrides?.time_zone || STORE_TZ[p] || 'UTC', cells = ph.filter(x => x.market === m.market);
      for (const x of cells) seen.push({ program: p, local_date: x.local_date, from: seenFrom(p, tz, x.local_date, x.local_hour), items: Number(x.amz_items ?? 0), revenue: Number(x.amz_revenue ?? 0) });
      for (let d = plus(from, -2).slice(0, 10); d <= plus(to, 1).slice(0, 10); d = plus(d, 1).slice(0, 10)) {
        const s = st.find(x => x.market === m.market && x.amz_today_date === d), h = cells.filter(x => x.local_date === d);
        if (s || h.length) totals.push({ program: p, local_date: d, items: s ? Number(s.amz_today_items ?? 0) : h.reduce((a, x) => a + Number(x.amz_items ?? 0), 0),
          revenue: s ? Number(s.amz_today_revenue ?? 0) : h.reduce((a, x) => a + Number(x.amz_revenue ?? 0), 0) });
      }
    }

    // first orders of each tag in the month
    const need = Array.from(new Set(rises.map(r => `${r.tag_id}|${r.month}`))), firstAt = new Map<string, number>();
    const got = await Promise.all(need.map(async k => { const [tag, month] = k.split('|');
      const { data, error } = await db.from('amazon_purchase_deltas').select('scraped_at').eq('tag_id', tag).like('source_file', `%\\_mtd\\_${month}\\_%`).gt('delta_items_ordered', 0)
        .order('scraped_at').limit(1);
      if (!error && data?.[0]) firstAt.set(k, ms(data[0].scraped_at)); return !error; }));
    if (got.includes(false)) return [];
    return hourlyAdds(split, rises, totals, seen, (tag, month, at) => (firstAt.get(`${tag}|${month}`) ?? Infinity) < ms(at)).filter(a => a.local_date >= from && a.local_date <= to);
  } catch { return []; }
}
