'use client';
// ============================================
// Admin "KSP" tab — KSP Pulse panel v1 (2026-12-13)
// ============================================
// Owner 12-13: "same concept as the AMZ panel ... daily/monthly/hourly stats on the GADS ACCOUNT <> EARNING ACCOUNT.
// we have only 1 GADS account and 1 ksp account ... 100% live stats, no guessing ... keep it simple."
// ONE Google Ads account (950-245-9364, ILS, Israel clock) side by side with the ONE KSP account (orders / sales /
// commission from KSP `purchases`). No estimates: every number is what the two accounts report.
// Data: /api/admin/ksp (admin_ksp_pulse RPC over ksp_pulse_hourly, GROUP BY in DB), written by the worker job
// KSP_AFF/ksp_pulse/ksp_pulse_job.py every 15 min. Profit = commission − spend. ROAS = commission ÷ spend.
// ============================================
import { useState, useEffect, useCallback, useMemo } from 'react';
import { Inter } from 'next/font/google';

const inter = Inter({ subsets: ['latin'], display: 'swap' });

type View = 'hour' | 'day' | 'month';
interface Row { k: string; cost: number; clicks: number; clickouts: number; gads_purchases: number; gads_purchase_value: number;
  orders: number; items: number; sales: number; commission: number; updated_at: string }
interface Status { enabled: boolean; job_last_run: string | null; job_last_ok: string | null; job_last_error: string | null;
  ksp_last_insert: string | null; gads_ops_count: number | null; job_version: string | null }
interface Resp { generated_at: string; view: View; from: string; to: string; status: Status | null; rows: Row[] }
type Sum = Omit<Row, 'k' | 'updated_at'>;
const KEYS: (keyof Sum)[] = ['cost', 'clicks', 'clickouts', 'gads_purchases', 'gads_purchase_value', 'orders', 'items', 'sales', 'commission'];

const IL = 'Asia/Jerusalem';
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function ilNow() {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: IL, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false }).formatToParts(new Date());
  const g = (t: string) => p.find(x => x.type === t)?.value ?? '0';
  return { date: `${g('year')}-${g('month')}-${g('day')}`, h: Number(g('hour')) % 24 };
}
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const addMonths = (d: string, n: number) => { const t = new Date(d.slice(0, 7) + '-01T00:00:00Z'); t.setUTCMonth(t.getUTCMonth() + n); return t.toISOString().slice(0, 10); };
const monthEnd = (d: string) => addDays(addMonths(d, 1), -1);
const dayLabel = (d: string) => `${DOW[new Date(d + 'T00:00:00Z').getUTCDay()]} ${Number(d.slice(8))} ${MON[Number(d.slice(5, 7)) - 1]}`;
const monthLabel = (d: string) => `${MON[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;

const n0 = (v: number | null | undefined) => (v == null || !isFinite(v) ? '—' : Math.round(v).toLocaleString('en-US'));
const n1 = (v: number | null | undefined) => (v == null || !isFinite(v) ? '—' : (Math.round(v * 10) / 10).toLocaleString('en-US'));
const ils = (v: number | null | undefined) => (v == null || !isFinite(v) ? '—' : (v < 0 ? '−₪' : '₪') + n0(Math.abs(v)));
const ilsS = (v: number | null | undefined) => (v == null || !isFinite(v) ? '—' : Math.round(v) === 0 ? '₪0' : (v > 0 ? '+₪' : '−₪') + n0(Math.abs(v)));
const c2 = (v: number | null | undefined) => (v == null || !isFinite(v) ? '—' : '₪' + v.toFixed(2));
const roas = (comm: number, cost: number) => (cost > 0 ? Math.round((comm / cost) * 100) + '%' : '—');
const profitCls = (v: number | null) => (v == null ? '' : v > 0.5 ? 'text-emerald-300' : v < -0.5 ? 'text-red-300' : '');
const ago = (iso: string | null | undefined) => {
  if (!iso) return '—';
  const m = (Date.now() - new Date(iso).getTime()) / 6e4;
  return m < 60 ? `${Math.max(0, Math.round(m))} min ago` : m < 48 * 60 ? `${(m / 60).toFixed(1)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const ilTime = (iso: string | null | undefined) => (iso ? new Intl.DateTimeFormat('en-GB', { timeZone: IL, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) : '—');
const total = (rows: Row[]): Sum => Object.fromEntries(KEYS.map(k => [k, rows.reduce((s, r) => s + Number(r[k] || 0), 0)])) as Sum;
const asRow = (r: Row): Row => ({ ...r, ...Object.fromEntries(KEYS.map(k => [k, Number(r[k] || 0)])) });

export default function KspTab({ adminKey }: { adminKey: string }) {
  const now = ilNow();
  const [view, setView] = useState<View>('day');
  const [anchor, setAnchor] = useState<string>(now.date);   // hour: the day · day: any date in the month · month: last month shown
  const [data, setData] = useState<Resp | null>(null);
  const [month, setMonth] = useState<Resp | null>(null);    // this month by day → Today / This month cards
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const range = useMemo(() => {
    if (view === 'hour') return { from: anchor, to: anchor };
    if (view === 'day') return { from: anchor.slice(0, 8) + '01', to: monthEnd(anchor) };
    return { from: addMonths(anchor, -12), to: monthEnd(anchor) };
  }, [view, anchor]);

  const get = useCallback(async (v: View, from: string, to: string): Promise<Resp> => {
    const r = await fetch(`/api/admin/ksp?view=${v}&from=${from}&to=${to}`, { headers: { 'x-admin-key': adminKey }, cache: 'no-store' });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
    return r.json();
  }, [adminKey]);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const t = ilNow().date;
      const [a, b] = await Promise.all([get(view, range.from, range.to), get('day', t.slice(0, 8) + '01', t)]);
      setData(a); setMonth(b);
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, [get, view, range]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { const t = setInterval(load, 5 * 60e3); return () => clearInterval(t); }, [load]);

  // all buckets of the period, missing ones = future (or not written yet)
  const rows = useMemo(() => {
    const by = new Map((data?.rows ?? []).map(r => [r.k, asRow(r)]));
    const out: { key: string; label: string; sub?: string; row: Row | null; future: boolean; now: boolean }[] = [];
    if (view === 'hour') {
      for (let h = 0; h < 24; h++) {
        const k = `${anchor} ${String(h).padStart(2, '0')}`;
        const fut = anchor > now.date || (anchor === now.date && h > now.h);
        out.push({ key: k, label: `${String(h).padStart(2, '0')}:00`, row: by.get(k) ?? null, future: fut, now: anchor === now.date && h === now.h });
      }
    } else if (view === 'day') {
      for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
        out.push({ key: d, label: dayLabel(d), row: by.get(d) ?? null, future: d > now.date, now: d === now.date });
      }
    } else {
      for (let m = range.from; m <= range.to; m = addMonths(m, 1)) {
        const k = m.slice(0, 7);
        out.push({ key: k, label: monthLabel(m), row: by.get(k) ?? null, future: m > now.date, now: k === now.date.slice(0, 7) });
      }
    }
    return out;
  }, [data, view, anchor, range, now.date, now.h]);

  const T = useMemo(() => total((data?.rows ?? []).map(asRow)), [data]);
  const today = useMemo(() => total((month?.rows ?? []).map(asRow).filter(r => r.k === now.date)), [month, now.date]);
  const mtd = useMemo(() => total((month?.rows ?? []).map(asRow)), [month]);
  const st = data?.status ?? month?.status ?? null;
  const stale = !st?.job_last_run || Date.now() - new Date(st.job_last_run).getTime() > 60 * 6e4;

  const periodLabel = view === 'hour' ? dayLabel(anchor) + (anchor === now.date ? ' (today)' : '')
    : view === 'day' ? monthLabel(anchor) : `${monthLabel(range.from)} – ${monthLabel(range.to)}`;
  const step = (n: number) => setAnchor(a => {
    const next = view === 'hour' ? addDays(a, n) : view === 'day' ? addMonths(a, n) : addMonths(a, 12 * n);
    return next > now.date ? now.date : next;
  });
  const atEnd = view === 'hour' ? anchor >= now.date : anchor.slice(0, 7) >= now.date.slice(0, 7);

  const th = 'px-3 py-2.5 font-semibold text-[13px] text-[#94a0bd] text-center whitespace-nowrap bg-[#1a2440] border-b border-[#24304d]';
  const td = 'px-3 py-2 text-center tabular-nums whitespace-nowrap';
  const B = 'border-l border-[#24304d]';
  const btn = (on: boolean) => `px-3.5 py-1.5 rounded-lg text-sm font-semibold ${on ? 'bg-blue-500 text-white' : 'text-[#c3cbe0] hover:text-white'}`;

  const card = (title: string, s: Sum) => {
    const p = s.commission - s.cost;
    return (
      <div className="bg-[#121a2e] border border-[#24304d] rounded-2xl px-4 py-3.5 flex flex-col gap-2 min-w-0">
        <div className="text-[13px] font-semibold text-[#94a0bd] uppercase tracking-wide">{title}</div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-2">
          <div><div className="text-[12px] text-[#94a0bd]">Google Ads spend</div><div className="text-xl font-extrabold text-white tabular-nums">{ils(s.cost)}</div></div>
          <div><div className="text-[12px] text-[#94a0bd]">KSP commission</div><div className="text-xl font-extrabold text-emerald-300 tabular-nums">{ils(s.commission)}</div></div>
          <div><div className="text-[12px] text-[#94a0bd]">Profit</div><div className={`text-xl font-extrabold tabular-nums ${profitCls(p)}`}>{ilsS(p)}</div></div>
          <div><div className="text-[12px] text-[#94a0bd]">ROAS</div><div className="text-xl font-extrabold text-white tabular-nums">{roas(s.commission, s.cost)}</div></div>
        </div>
        <div className="text-[13px] text-[#c3cbe0] tabular-nums">{n0(s.clicks)} clicks · {n0(s.orders)} orders · sales {ils(s.sales)}</div>
      </div>
    );
  };

  return (
    <div className={`${inter.className} flex flex-col gap-4 text-[15px] text-[#e6ebf5]`}>
      {/* sticky bar: view + period */}
      <div className="sticky top-0 z-30 -mx-4 md:-mx-6 px-4 md:px-6 py-2.5 bg-[#0b1020]/95 backdrop-blur border-b border-[#24304d] flex flex-wrap gap-2.5 items-center">
        <div className="flex gap-0.5 bg-[#121a2e] border border-[#33416a] rounded-xl p-1" role="group" aria-label="View">
          {([['hour', 'By hour'], ['day', 'By day'], ['month', 'By month']] as [View, string][]).map(([v, l]) => (
            <button key={v} type="button" onClick={() => setView(v)} className={btn(view === v)} aria-pressed={view === v}>{l}</button>
          ))}
        </div>
        <div className="flex items-center gap-1 bg-[#121a2e] border border-[#33416a] rounded-xl p-1">
          <button type="button" onClick={() => step(-1)} className="px-3 py-1.5 rounded-lg text-[#c3cbe0] hover:text-white font-bold" aria-label="Previous">‹</button>
          <span className="px-2 text-sm font-semibold text-white min-w-[150px] text-center tabular-nums">{periodLabel}</span>
          <button type="button" onClick={() => step(1)} disabled={atEnd} className="px-3 py-1.5 rounded-lg text-[#c3cbe0] hover:text-white font-bold disabled:opacity-30" aria-label="Next">›</button>
        </div>
        {!atEnd && <button type="button" onClick={() => setAnchor(now.date)} className="px-3 py-1.5 rounded-xl text-sm font-semibold border border-[#33416a] bg-[#121a2e] text-[#c3cbe0]">Now</button>}
        <button type="button" onClick={load} disabled={loading} className="ml-auto px-3.5 py-1.5 rounded-xl text-sm font-semibold bg-blue-600 text-white disabled:opacity-50">{loading ? '…' : 'Refresh'}</button>
      </div>

      {err && <div className="bg-red-500/10 border border-red-500/40 text-red-300 rounded-xl px-4 py-2.5 text-sm">Could not load: {err}</div>}

      <div className="grid lg:grid-cols-2 gap-3.5">
        {card(`Today · ${dayLabel(now.date)}`, today)}
        {card(`This month · ${monthLabel(now.date)}`, mtd)}
      </div>

      {/* freshness: what each account has delivered so far */}
      <div className={`text-[13px] rounded-xl px-4 py-2 border ${stale || st?.job_last_error ? 'border-amber-400/50 bg-amber-400/10 text-amber-200' : 'border-[#24304d] bg-[#121a2e] text-[#94a0bd]'}`}>
        Updated {ago(st?.job_last_run)} ({ilTime(st?.job_last_run)} IL) · KSP orders last arrived {ago(st?.ksp_last_insert)} (KSP report is read every 2 h)
        · Google Ads hours fill in 1–3 h late{st?.job_last_error ? <> · <b>Last run error:</b> {st.job_last_error}</> : null}
        {st && !st.enabled ? <> · <b>Job switched off</b></> : null}
      </div>

      <div className="overflow-x-auto border border-[#24304d] rounded-xl">
        <table className="w-full min-w-[980px] text-[16px] border-separate border-spacing-0">
          <thead><tr>
            <th className={`${th} text-left sticky left-0 z-20 rounded-tl-xl`}>{view === 'hour' ? 'Hour (IL)' : view === 'day' ? 'Day' : 'Month'}</th>
            <th className={`${th} ${B} text-white`}>Spend</th>
            <th className={`${th} text-emerald-300`}>Commission</th>
            <th className={th}>Profit</th>
            <th className={th} title="Commission ÷ spend">ROAS</th>
            <th className={`${th} ${B}`}>Clicks</th>
            <th className={th}>CPC</th>
            <th className={th} title="Google Ads conversion &quot;Outbound click&quot;">Ads clickouts</th>
            <th className={`${th} ${B}`}>KSP orders</th>
            <th className={th}>Items</th>
            <th className={th} title="Sum of order lines as KSP reports them">Sales</th>
            <th className={`${th} ${B} rounded-tr-xl`} title="Google Ads conversion &quot;purchases&quot; (uploaded KSP orders with a Google click id, counted by Google)">Ads purchases</th>
          </tr></thead>
          <tbody>
            {rows.map(({ key, label, row, future, now: isNow }, i) => {
              const zb = isNow ? 'bg-yellow-400/10' : i % 2 ? 'bg-[#172140]' : 'bg-[#121a2e]';
              const r = row, p = r ? r.commission - r.cost : null;
              const dash = future || !r;
              return (
                <tr key={key} className={`${zb} ${future ? 'opacity-45 text-[#94a0bd]' : ''}`}>
                  <td className={`${td} text-left sticky left-0 font-semibold ${isNow ? 'bg-[#2a2c2a]' : zb}`}>{label}</td>
                  <td className={`${td} ${B} font-bold text-white`}>{dash ? '—' : ils(r!.cost)}</td>
                  <td className={`${td} font-bold text-emerald-300`}>{dash ? '—' : ils(r!.commission)}</td>
                  <td className={`${td} font-semibold ${profitCls(p)}`}>{dash ? '—' : ilsS(p)}</td>
                  <td className={td}>{dash ? '—' : roas(r!.commission, r!.cost)}</td>
                  <td className={`${td} ${B}`}>{dash ? '—' : n0(r!.clicks)}</td>
                  <td className={td}>{dash || !r!.clicks ? '—' : c2(r!.cost / r!.clicks)}</td>
                  <td className={td}>{dash ? '—' : n1(r!.clickouts)}</td>
                  <td className={`${td} ${B}`}>{dash ? '—' : n0(r!.orders)}</td>
                  <td className={td}>{dash ? '—' : n0(r!.items)}</td>
                  <td className={td}>{dash ? '—' : ils(r!.sales)}</td>
                  <td className={`${td} ${B}`}>{dash ? '—' : n1(r!.gads_purchases)}</td>
                </tr>
              );
            })}
            <tr className="font-bold">
              <td className={`${td} text-left sticky left-0 bg-[#1a2440] rounded-bl-xl`}>Total</td>
              <td className={`${td} ${B} bg-[#1a2440] text-white`}>{ils(T.cost)}</td>
              <td className={`${td} bg-[#1a2440] text-emerald-300`}>{ils(T.commission)}</td>
              <td className={`${td} bg-[#1a2440] ${profitCls(T.commission - T.cost)}`}>{ilsS(T.commission - T.cost)}</td>
              <td className={`${td} bg-[#1a2440]`}>{roas(T.commission, T.cost)}</td>
              <td className={`${td} ${B} bg-[#1a2440]`}>{n0(T.clicks)}</td>
              <td className={`${td} bg-[#1a2440]`}>{T.clicks ? c2(T.cost / T.clicks) : '—'}</td>
              <td className={`${td} bg-[#1a2440]`}>{n1(T.clickouts)}</td>
              <td className={`${td} ${B} bg-[#1a2440]`}>{n0(T.orders)}</td>
              <td className={`${td} bg-[#1a2440]`}>{n0(T.items)}</td>
              <td className={`${td} bg-[#1a2440]`}>{ils(T.sales)}</td>
              <td className={`${td} ${B} bg-[#1a2440] rounded-br-xl`}>{n1(T.gads_purchases)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="text-[13px] text-[#94a0bd] m-0">
        Both sides on the Israel clock. Spend, clicks and clickouts = Google Ads account 950-245-9364. Orders, sales and commission = the KSP
        affiliate report (KSP orders table), placed by order time. Profit = commission − spend. ROAS = commission ÷ spend.
      </p>
    </div>
  );
}
