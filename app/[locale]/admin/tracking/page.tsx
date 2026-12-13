'use client';
// ============================================
// Admin Tracking Dashboard — /admin/tracking
// ============================================
// Created: 2026-03-28
// Last Modified: 2026-05-21 (GEOS1)
// v1.1: Standalone dashboard for monitoring tag rotation system.
// v1.2: Added Users tab — new/returning, cross-source, click rates, journeys.
// v1.3: Expandable user rows with session timeline.
// v1.4 (GEOS1): 5-state geo filter (All / Gulf / Europe / Intl) + country
//       drilldown. Per-geo KPI strip + Top countries panel in Overview.
//       Geo column in Sessions + Users. Per-geo cards + Share Clickouts in
//       Funnel. By-Program panel in Tag Pool. See geos1-workspace/
//       admin-mockup.html for the approved design.
// v1.5 (2026-11-15): + "Markets" tab (Market Pulse panel) → MarketsTab.tsx,
//       data from /api/admin/markets (admin_market_pulse RPC).
// v1.6 (2026-12-13): + "KSP" tab (KSP Pulse panel) → KspTab.tsx, data from /api/admin/ksp.
// ============================================

import { useState, useEffect, useCallback, Fragment } from 'react';
import { CONFIG } from '@/lib/utils';
import MarketsTab from './MarketsTab';
import KspTab from './KspTab';
import DevNotes from './DevNotes';
import { ALL_PROGRAMS, type GeoGroup, type GeoProgram } from '@/lib/geo-config';
import { adminRegionOf, type AdminRegion } from '@/lib/admin-regions';

interface Session {
  session_id: string;
  gclid: string | null;
  assigned_tag: string;
  traffic_source: string;
  landing_page: string;
  clicked_asins: string[];
  click_timestamps: string[];
  user_agent: string;
  ip_country: string;
  created_at: string;
  last_activity: string;
  status: string;
  // GEOS1: server-resolved geo group (gulf | europe | international)
  geo_group: GeoGroup;
  region?: AdminRegion;   // 2026-09-29: admin region (badge)
}

interface TagPoolEntry {
  tag_id: string;
  tag_type: string;
  status: string;
  assigned_at: string | null;
  expires_at: string | null;
  // GEOS1: AMZ12 tier flags — used by "Currently busy" tier badges
  is_stable?: boolean;
  seeding_cohort?: boolean;
  // MG5: program (all 18) + language token (seo tags carry it; NULL otherwise)
  program?: string;
  locale?: string | null;
}

// MG5: one row per (program × source × language) — the "which language converts
// per geo" money view. sessions/clicks are click-side; orders/revenue are money-side.
interface LangSplitRow {
  program: string;
  source: string;
  locale: string;
  sessions: number;
  clicks: number;
  with_gclid: number;
  orders: number;
  revenue: number;
}

interface DailyStat {
  date: string;
  sessions: number;
  with_gclid: number;
  with_clicks: number;
  total_asins: number;
  sources: Record<string, number>;
}

interface UserSessionDetail {
  created_at: string;
  traffic_source: string;
  landing_page: string;
  assigned_tag: string;
  has_gclid: boolean;
  clicked_asins: string[];
}

interface UserEntry {
  user_id: string;
  sessions: number;
  first_seen: string;
  last_seen: string;
  sources: string[];
  pages: string[];
  total_asin_clicks: number;
  has_gclid: boolean;
  gclid_sessions: number;
  tags: string[];
  countries: string[];
  sites: string[];
  is_returning: boolean;
  has_cross_source: boolean;
  session_details: UserSessionDetail[];
  // GEOS1: server-derived from primary country
  primary_country: string | null;
  geo_group: GeoGroup;
  region?: AdminRegion;   // 2026-09-29
}

interface UserSummary {
  total_users: number;
  new_users: number;
  returning_users: number;
  cross_source_users: number;
  users_with_clicks: number;
  users_with_gclid: number;
  avg_sessions: string;
  returning_click_rate: string;
  new_click_rate: string;
}

interface ByGeoBucket {
  sessions: number;
  with_gclid: number;
  with_clicks: number;
  total_asins: number;
}

interface TopCountry {
  code: string;
  count: number;
  geo_group: GeoGroup;
  region?: AdminRegion;   // 2026-09-29
}

interface ByProgramRow {
  group: GeoGroup;
  amazonDomain: string;
  defaultTag: string;
  tags: number;
  sessions: number;
  clicks: number;
}
// Per-program rollup keyed by GeoProgram, populated for ALL_PROGRAMS by the API.
type ByProgram = Partial<Record<GeoProgram, ByProgramRow>>;

interface TrackingData {
  tag_pool: TagPoolEntry[];
  sessions: Session[];
  daily_stats: DailyStat[];
  users: UserEntry[];
  user_summary: UserSummary;
  // GEOS1 aggregations
  by_geo: { gulf: ByGeoBucket; europe: ByGeoBucket; international: ByGeoBucket };
  // 2026-09-29: admin regions — 4 program regions + 'other' (non-program geos).
  by_region?: Record<AdminRegion, ByGeoBucket>;
  top_countries: TopCountry[];
  by_program: ByProgram;
  // Phase 2: accurate, bot-excluded full-range aggregates.
  source_breakdown?: Record<string, number>;
  top_pages?: [string, { visits: number; clicks: number }][];
  // MG5: program × source × language money view (global).
  lang_split?: LangSplitRow[];
  meta: {
    total_sessions: number;
    totals?: { sessions: number; with_gclid: number; with_clicks: number; total_asins: number; bots_excluded: number };
    date_range: { from: string; to: string; days: number };
    geo_filter?: string;
    country_filter?: string | null;
    generated_at: string;
  };
}

function timeAgo(ts: string) {
  const diff = Date.now() - new Date(ts).getTime();
  const m = Math.floor(diff / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

// GEOS1: time-until for FUTURE timestamps (tag expires_at). Returns
// "expired", "30m", "3h 18m", "23h 50m". timeAgo() is wrong for the future
// because it floors negative diffs to "just now".
function timeUntil(ts: string) {
  const diffMs = new Date(ts).getTime() - Date.now();
  if (diffMs <= 0) return 'expired';
  const m = Math.floor(diffMs / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h < 24) return `${h}h ${mm}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

function formatDate(d: string) {
  return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}

const SRC_COLORS: Record<string, string> = {
  gads: '#3b82f6', seo: '#10b981', direct: '#6b7280', fb: '#a855f7',
  bing: '#14b8a6', chatgpt: '#ec4899', other: '#f59e0b',
};

const SRC_BG: Record<string, string> = {
  gads: 'bg-blue-100 text-blue-800', seo: 'bg-emerald-100 text-emerald-800',
  direct: 'bg-gray-100 text-gray-700', fb: 'bg-purple-100 text-purple-800',
  bing: 'bg-teal-100 text-teal-800', chatgpt: 'bg-pink-100 text-pink-800',
  other: 'bg-amber-100 text-amber-800',
};

// 2026-09-29: admin REGION badges (lib/admin-regions.ts) — replaces the 3-way
// Gulf/EU/INTL badge. 'other' = non-program geos (world-wide fallback / bot noise).
const REGION_LABEL: Record<AdminRegion, string> = {
  gulf: 'GULF', europe: 'EU', americas: 'AMER', apac: 'APAC', other: 'OTHER',
};
const REGION_BADGE: Record<AdminRegion, string> = {
  gulf:     'bg-emerald-900 text-emerald-300',
  europe:   'bg-blue-900 text-blue-300',
  americas: 'bg-purple-900 text-purple-300',
  apac:     'bg-amber-900 text-amber-300',
  other:    'bg-gray-800 text-gray-400',
};
const regionOfRow = (r: { region?: AdminRegion; ip_country?: string | null; code?: string }) =>
  r.region || adminRegionOf(r.ip_country ?? (r.code && r.code !== '_unknown' ? r.code : null));

const ADMIN_REGION_TOTAL = (b: Record<AdminRegion, { sessions: number }>) =>
  (Object.values(b) as { sessions: number }[]).reduce((n, x) => n + x.sessions, 0);

// The program-region cards (Overview + Funnel). 'other' is shown as a separate noise tile.
const REGION_CARDS: { key: Exclude<AdminRegion, 'other'>; label: string; bg: string; accent: string; sub: string }[] = [
  { key: 'gulf',     label: '🇦🇪 Gulf · .ae / .sa',               bg: 'bg-emerald-900/20 border-emerald-800/40', accent: 'text-emerald-300', sub: 'text-emerald-400' },
  { key: 'europe',   label: '🇪🇺 Europe · 10 stores',             bg: 'bg-blue-900/20 border-blue-800/40',       accent: 'text-blue-300',    sub: 'text-blue-400' },
  { key: 'americas', label: '🌎 Americas · .com / .ca / .com.br', bg: 'bg-purple-900/20 border-purple-800/40',   accent: 'text-purple-300',  sub: 'text-purple-400' },
  { key: 'apac',     label: '🌏 Asia-Pacific · .jp / .au / .sg',  bg: 'bg-amber-900/20 border-amber-800/40',     accent: 'text-amber-300',   sub: 'text-amber-400' },
];

// Country drilldown options — 2026-09-29: every PROGRAM country (+ PT, routed to amazon.es
// until its own program), grouped by admin region, most important first; non-program
// geos (IN/IL/CN — fallback traffic, mostly bots) last.
const COUNTRY_OPTIONS: { code: string; name: string; region: AdminRegion }[] = [
  { code: 'AE', name: 'AE — UAE',            region: 'gulf' },
  { code: 'SA', name: 'SA — Saudi Arabia',   region: 'gulf' },
  { code: 'OM', name: 'OM — Oman',           region: 'gulf' },
  { code: 'QA', name: 'QA — Qatar',          region: 'gulf' },
  { code: 'BH', name: 'BH — Bahrain',        region: 'gulf' },
  { code: 'KW', name: 'KW — Kuwait',         region: 'gulf' },
  { code: 'GB', name: 'GB — United Kingdom', region: 'europe' },
  { code: 'DE', name: 'DE — Germany',        region: 'europe' },
  { code: 'ES', name: 'ES — Spain',          region: 'europe' },
  { code: 'PT', name: 'PT — Portugal (→ amazon.es)', region: 'europe' },
  { code: 'FR', name: 'FR — France',         region: 'europe' },
  { code: 'IT', name: 'IT — Italy',          region: 'europe' },
  { code: 'NL', name: 'NL — Netherlands',    region: 'europe' },
  { code: 'IE', name: 'IE — Ireland',        region: 'europe' },
  { code: 'BE', name: 'BE — Belgium',        region: 'europe' },
  { code: 'SE', name: 'SE — Sweden',         region: 'europe' },
  { code: 'PL', name: 'PL — Poland',         region: 'europe' },
  { code: 'US', name: 'US — United States',  region: 'americas' },
  { code: 'CA', name: 'CA — Canada',         region: 'americas' },
  { code: 'BR', name: 'BR — Brazil',         region: 'americas' },
  { code: 'JP', name: 'JP — Japan',          region: 'apac' },
  { code: 'AU', name: 'AU — Australia',      region: 'apac' },
  { code: 'SG', name: 'SG — Singapore',      region: 'apac' },
  { code: 'IN', name: 'IN — India',          region: 'other' },
  { code: 'IL', name: 'IL — Israel',         region: 'other' },
  { code: 'CN', name: 'CN — China',          region: 'other' },
];
const OPTION_GROUPS: { region: AdminRegion; label: string }[] = [
  { region: 'gulf', label: 'Gulf' }, { region: 'europe', label: 'Europe' },
  { region: 'americas', label: 'Americas' }, { region: 'apac', label: 'Asia-Pacific' },
  { region: 'other', label: 'Non-program (fallback / bots)' },
];

// 2026-09-29: geo filter = admin region ('intl' retired from the UI; API still accepts it).
type GeoFilter = 'all' | AdminRegion;

// MG5 (2026-07-28): date-range presets. 'today'/'yesterday' are single Dubai
// days (yesterday sends mode=yesterday → server caps the window at today 00:00);
// the rest are open-ended rolling windows ending at now. days = span sent to the API.
type RangePreset = 'today' | 'yesterday' | '7' | '14' | '30';
const RANGE_META: Record<RangePreset, { days: number; mode: string; label: string }> = {
  today:     { days: 1,  mode: 'today',     label: 'Today' },
  yesterday: { days: 1,  mode: 'yesterday', label: 'Yesterday' },
  '7':       { days: 7,  mode: 'rolling',   label: 'Last 7 days' },
  '14':      { days: 14, mode: 'rolling',   label: 'Last 14 days' },
  '30':      { days: 30, mode: 'rolling',   label: 'Last 30 days' },
};

export default function AdminTracking() {
  const [password, setPassword] = useState('');
  const [authenticated, setAuthenticated] = useState(false);
  const [data, setData] = useState<TrackingData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // owner 11-21: after a page reload open on Today (was last 7 days) and on the Markets tab
  const [range, setRange] = useState<RangePreset>('today');
  const rangeMeta = RANGE_META[range];
  // GEOS1: 5-state geo filter + per-country drilldown. Country overrides geo.
  const [geoFilter, setGeoFilter] = useState<GeoFilter>('all');
  const [countryFilter, setCountryFilter] = useState<string>('');
  const [tab, setTab] = useState<'overview' | 'sessions' | 'tags' | 'funnel' | 'users' | 'languages' | 'markets' | 'ksp'>('markets');
  const [expandedUser, setExpandedUser] = useState<string | null>(null);
  // MG4.3 (2026-08-01): Tag Pool tab program scope so each program's pool
  // health / utilization / busy can be trusted individually (not just the AE
  // aggregate). 'all' = every real rotation pool combined. Client-side only —
  // the /api/admin/tracking payload already returns the full tag_pool.
  const [poolProgram, setPoolProgram] = useState<string>('all');

  // Check localStorage for saved password
  useEffect(() => {
    const saved = localStorage.getItem('tw_admin_key');
    if (saved) {
      setPassword(saved);
      setAuthenticated(true);
    }
  }, []);

  const fetchData = useCallback(async (pw?: string) => {
    const key = pw || password;
    setLoading(true);
    setError('');
    try {
      // GEOS1: send geo + country params. Country overrides geo server-side.
      const url = `/api/admin/tracking?key=${encodeURIComponent(key)}&days=${rangeMeta.days}&mode=${rangeMeta.mode}&geo=${geoFilter}${countryFilter ? `&country=${countryFilter}` : ''}`;
      const res = await fetch(url);
      if (res.status === 401) {
        setError('Wrong password');
        setAuthenticated(false);
        localStorage.removeItem('tw_admin_key');
        setLoading(false);
        return;
      }
      if (res.status === 503) {
        // Server has no ADMIN_PASSWORD configured — route fails closed (2026-11-14).
        setError('Admin access is not configured on the server (ADMIN_PASSWORD missing)');
        setAuthenticated(false);
        setLoading(false);
        return;
      }
      const json = await res.json();
      setData(json);
      setAuthenticated(true);
      localStorage.setItem('tw_admin_key', key);
    } catch (e) {
      setError('Failed to fetch data');
    }
    setLoading(false);
  }, [password, range, geoFilter, countryFilter]);

  useEffect(() => {
    if (authenticated && password) fetchData();
  }, [range, geoFilter, countryFilter, authenticated]);

  // Login screen
  if (!authenticated) {
    return (
      <div className="min-h-screen bg-gray-950 flex items-center justify-center p-4">
        <div className="bg-gray-900 rounded-2xl p-8 w-full max-w-sm border border-gray-800">
          <h1 className="text-white text-lg font-bold mb-1">Tracking Dashboard</h1>
          <p className="text-gray-500 text-sm mb-6">{new URL(CONFIG.siteUrl).hostname} admin</p>
          <input
            type="password"
            placeholder="Password"
            value={password}
            onChange={e => setPassword(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && fetchData()}
            className="w-full bg-gray-800 border border-gray-700 text-white rounded-lg px-4 py-3 text-sm mb-3 outline-none focus:border-blue-500"
          />
          {error && <p className="text-red-400 text-xs mb-3">{error}</p>}
          <button
            onClick={() => fetchData()}
            className="w-full bg-blue-600 hover:bg-blue-700 text-white font-medium py-3 rounded-lg text-sm transition-colors"
          >
            {loading ? 'Loading...' : 'Enter'}
          </button>
        </div>
      </div>
    );
  }

  if (!data) return (
    <div className="min-h-screen bg-gray-950 flex items-center justify-center">
      <p className="text-gray-400">Loading...</p>
    </div>
  );

  // Computed
  const { tag_pool, sessions, daily_stats, meta, by_geo, top_countries, by_program } = data;
  // MG5 (2026-07-24): the rotation pool is AE-only. Each non-AE program now has a
  // single static 'gads' marker tag; scope the busy/utilization gauge to AE so it
  // still measures the actual rotating pool (was over-counting the 17 static markers).
  const gadsTags = tag_pool.filter(t => t.tag_type === 'gads' && (t.program === 'ae' || t.program === undefined));
  const busyTags = gadsTags.filter(t => t.status === 'busy');

  // MG7 (2026-07-29): per-program rotation pools. A program has a REAL rotation
  // pool when it has >1 gads tag; the single-marker programs (one static gads tag)
  // are excluded. Scales automatically as programs are enabled (AE, SA, JP, US, …)
  // — no code change per program.
  const gadsByProgram: Record<string, TagPoolEntry[]> = {};
  for (const t of tag_pool) {
    if (t.tag_type !== 'gads') continue;
    const p = t.program || 'ae';
    (gadsByProgram[p] ||= []).push(t);
  }
  const rotationPools = Object.entries(gadsByProgram)
    .filter(([, tags]) => tags.length > 1)
    .map(([program, tags]) => ({
      program,
      total: tags.length,
      stable: tags.filter(t => t.is_stable).length,
      warming: tags.filter(t => t.seeding_cohort && !t.is_stable).length,
      reserve: tags.filter(t => !t.is_stable && !t.seeding_cohort).length,
      busy: tags.filter(t => t.status === 'busy').length,
    }))
    .sort((a, b) => b.total - a.total);
  // MG4.3 (2026-08-01): scope the pool / utilization / busy views to the
  // selected program. 'all' = every rotation pool combined. The selector only
  // offers programs that have a REAL pool (>1 gads tag) — same set as the
  // rotation-pools table — so per-program numbers are always meaningful.
  const poolPrograms = rotationPools.map(p => p.program);
  const poolScoped = (t: TagPoolEntry) =>
    (gadsByProgram[t.program || 'ae']?.length ?? 0) > 1 &&
    (poolProgram === 'all' || (t.program || 'ae') === poolProgram);
  const poolGadsTags = tag_pool.filter(t => t.tag_type === 'gads' && poolScoped(t));
  const poolBusyTags = poolGadsTags.filter(t => t.status === 'busy');
  const poolLabel = poolProgram === 'all' ? 'Rotation' : poolProgram.toUpperCase();

  // Phase 2: Overview headline numbers come from accurate, bot-excluded
  // full-range aggregates (server-side GROUP BY), NOT the capped `sessions`
  // display list. The `sessions`/`users` arrays remain a recent sample for
  // the Sessions/Users tabs only.
  const totals = meta.totals || { sessions: 0, with_gclid: 0, with_clicks: 0, total_asins: 0, bots_excluded: 0 };
  const sourceBreakdown: Record<string, number> = data.source_breakdown || {};
  const topPages: [string, { visits: number; clicks: number }][] = data.top_pages || [];

  return (
    <div className="min-h-screen bg-gray-950 text-gray-200">
      {/* Header */}
      <div className="border-b border-gray-800 px-4 md:px-6 py-4">
        <div className="max-w-7xl mx-auto flex flex-wrap gap-3 items-center justify-between">
          <div>
            <h1 className="text-lg font-bold text-white">{new URL(CONFIG.siteUrl).hostname} — Tracking</h1>
            <p className="text-xs text-gray-500 mt-0.5">
              {meta.total_sessions} sessions · {rangeMeta.label} · Updated {meta.generated_at ? timeAgo(meta.generated_at) : '—'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <select value={range} onChange={e => setRange(e.target.value as RangePreset)}
              className="bg-gray-800 border border-gray-700 text-sm text-gray-300 rounded-lg px-3 py-1.5 outline-none">
              <option value="today">Today</option>
              <option value="yesterday">Yesterday</option>
              <option value="7">Last 7 days</option>
              <option value="14">Last 14 days</option>
              <option value="30">Last 30 days</option>
            </select>
            {/* GEOS1: 5-state geo filter pill. Selecting a group clears country. */}
            <div className="flex items-center gap-0.5 bg-gray-900 border border-gray-700 rounded-lg p-0.5">
              {([
                { val: 'all',      label: '🌍 All' },
                { val: 'gulf',     label: '🇦🇪 Gulf' },
                { val: 'europe',   label: '🇪🇺 Europe' },
                { val: 'americas', label: '🌎 Americas' },
                { val: 'apac',     label: '🌏 Asia-Pac' },
                { val: 'other',    label: '🤖 Other' },
              ] as { val: GeoFilter; label: string }[]).map(g => (
                <button
                  key={g.val}
                  onClick={() => { setGeoFilter(g.val); setCountryFilter(''); }}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                    geoFilter === g.val && !countryFilter
                      ? 'bg-blue-900/60 border border-blue-700 text-blue-200'
                      : 'text-gray-400 hover:text-gray-200'
                  }`}>
                  {g.label}
                </button>
              ))}
            </div>
            {/* GEOS1: per-country drilldown. Overrides geo group server-side. */}
            <select
              value={countryFilter}
              onChange={e => { setCountryFilter(e.target.value); if (e.target.value) setGeoFilter('all'); }}
              className="bg-gray-800 border border-gray-700 text-sm text-gray-300 rounded-lg px-3 py-1.5">
              <option value="">🔍 Country: any</option>
              {OPTION_GROUPS.map(g => (
                <optgroup key={g.region} label={g.label}>
                  {COUNTRY_OPTIONS.filter(c => c.region === g.region).map(c => (
                    <option key={c.code} value={c.code}>{c.name}</option>
                  ))}
                </optgroup>
              ))}
            </select>
            <button onClick={() => fetchData()} disabled={loading}
              className="px-4 py-1.5 bg-blue-600 text-white text-sm font-medium rounded-lg hover:bg-blue-700 disabled:opacity-50">
              {loading ? '...' : 'Refresh'}
            </button>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="border-b border-gray-800 px-4 md:px-6">
        <div className="max-w-7xl mx-auto flex gap-1 pt-2 overflow-x-auto">
          {(['markets', 'ksp', 'overview', 'funnel', 'languages', 'sessions', 'users', 'tags'] as const).map(t => (
            <button key={t} onClick={() => setTab(t)}
              className={`px-4 py-2 text-sm font-medium rounded-t-lg transition-colors whitespace-nowrap ${tab === t ? 'bg-gray-800 text-white' : 'text-gray-500 hover:text-gray-300'}`}>
              {t === 'tags' ? 'Tag Pool' : t === 'ksp' ? 'KSP' : t.charAt(0).toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 md:px-6 py-6">

        {/* MARKETS (Market Pulse panel, 2026-11-15) — own data source (/api/admin/markets), ignores the range/geo filters above */}
        {tab === 'markets' && <MarketsTab adminKey={password} />}
        {/* KSP (KSP Pulse panel, 2026-12-13) — own data source (/api/admin/ksp), ignores the range/geo filters above */}
        {tab === 'ksp' && <KspTab adminKey={password} />}
        {/* dev-only design notes layer (never mounted in a production build) */}
        {tab === 'markets' && process.env.NODE_ENV === 'development' && <DevNotes />}

        {/* OVERVIEW */}
        {tab === 'overview' && (
          <>
            {/* GEOS1 per-geo KPI strip — only when filter is 'all' AND no country picked.
                Once narrowed, the 6-card row + tables already reflect the chosen geo. */}
            {/* 2026-09-29: 4 CLEAN program-region cards + a slim non-program noise tile. */}
            {geoFilter === 'all' && !countryFilter && data.by_region && (() => {
              const byRegion = data.by_region!;
              const other = byRegion.other;
              const allSessions = ADMIN_REGION_TOTAL(byRegion);
              return (
                <>
                  <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
                    {REGION_CARDS.map(g => {
                      const bucket = byRegion[g.key];
                      const cr = bucket.sessions > 0 ? ((bucket.with_clicks / bucket.sessions) * 100).toFixed(1) + '%' : '0%';
                      return (
                        <button key={g.key} onClick={() => { setGeoFilter(g.key); setCountryFilter(''); }}
                          className={`${g.bg} rounded-xl p-4 border text-left hover:brightness-125 transition`}>
                          <div className={`text-xs uppercase tracking-wide font-semibold mb-3 ${g.sub}`}>{g.label}</div>
                          <div className="grid grid-cols-3 gap-2 text-sm">
                            <div><div className="text-gray-500 text-[11px]">Sessions</div><div className={`text-2xl font-bold ${g.accent}`}>{bucket.sessions}</div></div>
                            <div><div className="text-gray-500 text-[11px]">AMZ Clicks</div><div className={`text-2xl font-bold ${g.accent}`}>{bucket.with_clicks}</div></div>
                            <div><div className="text-gray-500 text-[11px]">CR</div><div className={`text-2xl font-bold ${g.accent}`}>{cr}</div></div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                  <button onClick={() => { setGeoFilter('other'); setCountryFilter(''); }}
                    className="w-full mb-6 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-gray-800 bg-gray-900/60 px-4 py-2 text-xs text-gray-400 hover:bg-gray-800/60 text-left">
                    <span className="font-semibold text-gray-300">🤖 Non-program geos</span>
                    <span>{other.sessions} sessions ({allSessions > 0 ? ((other.sessions / allSessions) * 100).toFixed(1) : '0'}% of traffic)</span>
                    <span>{other.with_gclid} with GCLID</span>
                    <span>{other.with_clicks} AMZ clicks</span>
                    <span className="text-gray-600">world-wide fallback traffic — mostly bots / scrapers · click to inspect</span>
                  </button>
                </>
              );
            })()}

            {/* Stat cards */}
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 mb-6">
              {[
                { label: 'Sessions', value: totals.sessions, color: '#3b82f6' },
                { label: 'With GCLID', value: totals.with_gclid, color: '#a855f7' },
                { label: 'AMZ Clicks', value: totals.total_asins, color: '#10b981' },
                { label: 'Click Rate', value: `${totals.sessions > 0 ? ((totals.with_clicks / totals.sessions) * 100).toFixed(1) : '0'}%`, color: '#f59e0b' },
                { label: 'Tags Busy', value: `${busyTags.length}/${gadsTags.length}`, color: '#14b8a6' },
                { label: 'Bots Excluded', value: totals.bots_excluded, color: '#ef4444' },
              ].map(s => (
                <div key={s.label} className="bg-gray-900 rounded-xl p-4 border border-gray-800">
                  <div className="text-xs text-gray-500 uppercase tracking-wide mb-1">{s.label}</div>
                  <div className="text-2xl font-bold" style={{ color: s.color }}>{s.value}</div>
                </div>
              ))}
            </div>

            {/* Daily chart */}
            {daily_stats.length > 1 && (
              <div className="bg-gray-900 rounded-xl p-5 border border-gray-800 mb-6">
                <h2 className="text-sm font-semibold text-gray-400 mb-4">Daily sessions</h2>
                <div className="flex items-end gap-1.5 h-32">
                  {daily_stats.map(d => {
                    const maxSessions = Math.max(...daily_stats.map(x => x.sessions), 1);
                    const h = (d.sessions / maxSessions) * 100;
                    const clickH = (d.with_clicks / maxSessions) * 100;
                    return (
                      <div key={d.date} className="flex-1 flex flex-col items-center gap-1" title={`${d.date}: ${d.sessions} sessions, ${d.with_clicks} clicked, ${d.total_asins} ASINs`}>
                        <div className="w-full relative" style={{ height: '100px' }}>
                          <div className="absolute bottom-0 w-full bg-blue-500/30 rounded-t-sm" style={{ height: `${h}%` }} />
                          <div className="absolute bottom-0 w-full bg-emerald-500/60 rounded-t-sm" style={{ height: `${clickH}%` }} />
                        </div>
                        <span className="text-[10px] text-gray-600">{formatDate(d.date)}</span>
                      </div>
                    );
                  })}
                </div>
                <div className="flex gap-4 mt-3 text-xs text-gray-500">
                  <span className="flex items-center gap-1"><span className="w-3 h-3 rounded-sm bg-blue-500/30" /> Sessions</span>
                  <span className="flex items-center gap-1"><span className="w-3 h-3 rounded-sm bg-emerald-500/60" /> With Amazon clicks</span>
                </div>
              </div>
            )}

            {/* Sources + Top Countries (GEOS1) */}
            <div className="grid md:grid-cols-2 gap-4 mb-4">
              <div className="bg-gray-900 rounded-xl p-5 border border-gray-800">
                <h2 className="text-sm font-semibold text-gray-400 mb-3">Traffic sources</h2>
                <div className="space-y-2">
                  {Object.entries(sourceBreakdown).sort((a, b) => b[1] - a[1]).map(([src, count]) => (
                    <div key={src} className="flex items-center gap-3">
                      <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${SRC_BG[src] || SRC_BG.other}`}>{src}</span>
                      <div className="flex-1 bg-gray-800 rounded-full h-2">
                        <div className="h-2 rounded-full" style={{ width: `${(count / (totals.sessions || 1)) * 100}%`, backgroundColor: SRC_COLORS[src] || '#f59e0b' }} />
                      </div>
                      <span className="text-sm text-gray-400 w-12 text-right">{count}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* GEOS1 Top countries — derived server-side from filtered click_log */}
              <div className="bg-gray-900 rounded-xl p-5 border border-gray-800">
                <h2 className="text-sm font-semibold text-gray-400 mb-3">Top countries</h2>
                <div className="space-y-1.5 text-sm">
                  {top_countries && top_countries.length > 0 ? top_countries.slice(0, 10).map(c => (
                    <div key={c.code} className="flex items-center justify-between">
                      <span className="flex items-center gap-2">
                        <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${REGION_BADGE[regionOfRow(c)]}`}>{REGION_LABEL[regionOfRow(c)]}</span>
                        <span className="text-gray-300">{c.code === '_unknown' ? '— Unknown' : c.code}</span>
                      </span>
                      <span className="text-gray-500">{c.count}</span>
                    </div>
                  )) : <div className="text-gray-600 text-xs">No country data for this filter.</div>}
                </div>
              </div>
            </div>

            {/* Top landing pages — full width below */}
            <div className="bg-gray-900 rounded-xl p-5 border border-gray-800">
              <h2 className="text-sm font-semibold text-gray-400 mb-3">Top landing pages</h2>
              <div className="space-y-1.5">
                {topPages.map(([page, stats]) => (
                  <div key={page} className="flex items-center justify-between text-sm">
                    <span className="text-gray-400 truncate mr-2">{page}</span>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <span className="text-gray-500">{stats.visits}</span>
                      {stats.clicks > 0 && <span className="text-emerald-500 text-xs">→ {stats.clicks}</span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}

        {/* FUNNEL — the sanity check view */}
        {tab === 'funnel' && (
          <>
            <div className="bg-gray-900 rounded-xl p-6 border border-gray-800 mb-6">
              <h2 className="text-sm font-semibold text-gray-400 mb-4">Daily funnel — sanity check</h2>
              <p className="text-xs text-gray-600 mb-4">Compare these numbers with Google Ads clicks and Amazon Associates reports to verify data flow.</p>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left border-b border-gray-800">
                      <th className="px-3 py-2 text-xs font-medium text-gray-500">Date</th>
                      <th className="px-3 py-2 text-xs font-medium text-gray-500">Sessions</th>
                      <th className="px-3 py-2 text-xs font-medium text-gray-500">With GCLID</th>
                      <th className="px-3 py-2 text-xs font-medium text-gray-500">Clicked to AMZ</th>
                      <th className="px-3 py-2 text-xs font-medium text-gray-500">Total ASINs</th>
                      <th className="px-3 py-2 text-xs font-medium text-gray-500">Share Clickouts</th>
                      <th className="px-3 py-2 text-xs font-medium text-gray-500">Click Rate</th>
                      <th className="px-3 py-2 text-xs font-medium text-gray-500">Sources</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...daily_stats].reverse().map(d => (
                      <tr key={d.date} className="border-b border-gray-800/50 hover:bg-gray-800/30">
                        <td className="px-3 py-2.5 font-medium text-white">{d.date}</td>
                        <td className="px-3 py-2.5 text-blue-400">{d.sessions}</td>
                        <td className="px-3 py-2.5 text-purple-400">{d.with_gclid}</td>
                        <td className="px-3 py-2.5 text-emerald-400">{d.with_clicks}</td>
                        <td className="px-3 py-2.5 text-emerald-400">{d.total_asins}</td>
                        {/* GEOS1: Share Clickouts not in click_log today — ShareButton fires
                            data-ga-category="share" to GTM/GA. Placeholder pending integration. */}
                        <td className="px-3 py-2.5 text-gray-600 text-xs italic">— <span className="text-[10px]">(GA)</span></td>
                        <td className="px-3 py-2.5 text-amber-400">
                          {d.sessions > 0 ? ((d.with_clicks / d.sessions) * 100).toFixed(1) : '0'}%
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex gap-1.5 flex-wrap">
                            {Object.entries(d.sources).sort((a, b) => b[1] - a[1]).map(([src, count]) => (
                              <span key={src} className="text-xs text-gray-500">{src}:{count}</span>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] text-gray-500 mt-3 italic">Share Clickouts come from GTM dataLayer (Google Analytics), not click_log — placeholder pending integration.</p>
            </div>

            {/* GEOS1 per-geo funnel rollup — shown when filter is "all" */}
            {/* 2026-09-29: program regions (admin-regions); non-program noise lives in the Overview tile. */}
            {geoFilter === 'all' && !countryFilter && data.by_region && (
              <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
                {REGION_CARDS.map(r => ({ key: r.key, label: r.label, bg: r.bg, title: r.sub, val: r.accent })).map(g => {
                  const b = data.by_region![g.key];
                  const cr = b.sessions > 0 ? ((b.with_clicks / b.sessions) * 100).toFixed(1) + '%' : '0%';
                  return (
                    <div key={g.key} className={`rounded-xl p-4 border ${g.bg}`}>
                      <h3 className={`text-xs font-semibold uppercase mb-3 ${g.title}`}>{g.label}</h3>
                      <table className="w-full text-xs"><tbody className="text-gray-300">
                        <tr><td className="py-0.5 text-gray-500">Sessions</td><td className="text-right text-white font-medium">{b.sessions}</td></tr>
                        <tr><td className="py-0.5 text-gray-500">With GCLID</td><td className="text-right text-purple-300">{b.with_gclid}</td></tr>
                        <tr><td className="py-0.5 text-gray-500">AMZ Clicks</td><td className={`text-right font-bold ${g.val}`}>{b.with_clicks} ({cr})</td></tr>
                        <tr><td className="py-0.5 text-gray-500">Share Clickouts</td><td className="text-right text-gray-600 italic text-[11px]">— (GA)</td></tr>
                      </tbody></table>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Sanity comparison helper */}
            <div className="bg-gray-900 rounded-xl p-6 border border-amber-900/30 mb-6">
              <h2 className="text-sm font-semibold text-amber-400 mb-3">How to cross-check</h2>
              <div className="text-sm text-gray-400 space-y-2">
                <p><span className="text-white font-medium">Google Ads clicks</span> should roughly match <span className="text-purple-400">With GCLID</span> column (our system may miss some due to JS not loading, ad blockers, etc.)</p>
                <p><span className="text-white font-medium">Amazon Associates clicks</span> should be ≥ <span className="text-emerald-400">Total ASINs</span> (Amazon counts all clicks including same user clicking same product multiple times)</p>
                <p><span className="text-white font-medium">Expected ratios:</span> GCLID capture rate: 80-95% of G-Ads clicks · Amazon click rate: 8-15% of sessions</p>
                <p className="text-amber-500/80 text-xs mt-2">If Amazon shows 0 clicks for a day where our system shows clicks → check if the tracking IDs (twnrae*) are visible in Amazon reports. New tags may take 24-48h to appear.</p>
              </div>
            </div>
          </>
        )}

        {/* LANGUAGES — MG5: which language converts, per geo (program × source × language) */}
        {tab === 'languages' && (() => {
          const langSplit = data.lang_split || [];
          // Group rows by program; order programs by total sessions (revenue is
          // per-marketplace currency, so it can't rank programs against each other).
          const byProg: Record<string, LangSplitRow[]> = {};
          for (const r of langSplit) (byProg[r.program] ||= []).push(r);
          const progOrder = Object.keys(byProg).sort((a, b) => {
            const ses = (p: string) => byProg[p].reduce((s, r) => s + r.sessions, 0);
            return ses(b) - ses(a);
          });
          const fmt = (n: number) => n.toLocaleString('en-US');
          const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
          const totalOrders = langSplit.reduce((s, r) => s + r.orders, 0);
          const langRows = langSplit.filter(r => r.locale !== '-').length;
          return (
            <>
              <div className="bg-gray-900 rounded-xl p-5 border border-gray-800 mb-4">
                <h2 className="text-sm font-semibold text-gray-300 mb-1">Which language converts, per geo</h2>
                <p className="text-xs text-gray-500 leading-relaxed">
                  Every Amazon tag resolved to <span className="text-gray-300">program × source × language</span> via the tag pool.
                  Sessions &amp; clicks are the selected <span className="text-gray-300">{rangeMeta.label}</span> window (bot-excluded, all geos);
                  orders &amp; revenue are by tag over the same window (Amazon <span className="text-amber-400">reports purchases with a lag</span>, so
                  the language-split tags seeded 2026-07-20 fill in over the coming weeks).
                  Revenue is in each program&apos;s <span className="text-gray-300">marketplace currency</span> — never summed across programs.
                  <span className="text-gray-600"> gads is the paid rotation pool and is language-blind by design (shown as <span className="font-mono">—</span>).</span>
                </p>
              </div>

              {langSplit.length === 0 ? (
                <div className="bg-gray-900 rounded-xl p-8 border border-gray-800 text-center text-gray-600 text-sm">
                  No tagged traffic in this range.
                </div>
              ) : (
                <div className="bg-gray-900 rounded-xl border border-gray-800 overflow-hidden">
                  <div className="p-4 border-b border-gray-800 flex items-center justify-between flex-wrap gap-2">
                    <h2 className="text-sm font-semibold text-gray-300">By program · source · language</h2>
                    <span className="text-[11px] text-gray-500">{progOrder.length} programs · {langRows} language-split rows · {fmt(totalOrders)} orders in range</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="bg-gray-800/50 text-gray-400">
                        <tr>
                          <th className="text-left px-3 py-2">Source</th>
                          <th className="text-left px-3 py-2">Lang</th>
                          <th className="text-right px-3 py-2">Sessions</th>
                          <th className="text-right px-3 py-2">AMZ Clicks</th>
                          <th className="text-right px-3 py-2">Click-CR</th>
                          <th className="text-right px-3 py-2">Orders</th>
                          <th className="text-right px-3 py-2">Revenue</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-800/60 text-gray-300">
                        {progOrder.map(prog => {
                          const rows = [...byProg[prog]].sort((a, b) =>
                            b.revenue - a.revenue || b.sessions - a.sessions);
                          const sub = rows.reduce((s, r) => ({
                            sessions: s.sessions + r.sessions, clicks: s.clicks + r.clicks,
                            orders: s.orders + r.orders, revenue: s.revenue + r.revenue,
                          }), { sessions: 0, clicks: 0, orders: 0, revenue: 0 });
                          const subCr = sub.sessions > 0 ? `${((sub.clicks / sub.sessions) * 100).toFixed(1)}%` : '—';
                          return (
                            <Fragment key={prog}>
                              {/* Program subtotal header */}
                              <tr className="bg-gray-800/40">
                                <td className="px-3 py-2 font-mono text-white uppercase font-bold" colSpan={2}>{prog}</td>
                                <td className="px-3 py-2 text-right text-blue-300 font-medium">{fmt(sub.sessions)}</td>
                                <td className="px-3 py-2 text-right text-emerald-300 font-medium">{fmt(sub.clicks)}</td>
                                <td className="px-3 py-2 text-right text-amber-300">{subCr}</td>
                                <td className="px-3 py-2 text-right text-emerald-300 font-medium">{sub.orders > 0 ? fmt(sub.orders) : '—'}</td>
                                <td className="px-3 py-2 text-right text-emerald-300 font-medium">{sub.revenue > 0 ? money(sub.revenue) : '—'}</td>
                              </tr>
                              {rows.map(r => {
                                const cr = r.sessions > 0 ? `${((r.clicks / r.sessions) * 100).toFixed(1)}%` : '—';
                                const isLang = r.locale !== '-';
                                return (
                                  <tr key={`${prog}-${r.source}-${r.locale}`} className="hover:bg-gray-800/30">
                                    <td className="px-3 py-2 pl-6">
                                      <span className={`inline-block px-2 py-0.5 rounded text-[11px] font-medium ${SRC_BG[r.source] || SRC_BG.other}`}>{r.source}</span>
                                    </td>
                                    <td className="px-3 py-2">
                                      {isLang
                                        ? <span className="inline-block px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-indigo-900/60 text-indigo-300 uppercase">{r.locale}</span>
                                        : <span className="text-gray-600 font-mono">—</span>}
                                    </td>
                                    <td className="px-3 py-2 text-right text-gray-300">{fmt(r.sessions)}</td>
                                    <td className="px-3 py-2 text-right text-gray-300">{r.clicks > 0 ? fmt(r.clicks) : '—'}</td>
                                    <td className="px-3 py-2 text-right text-gray-500">{cr}</td>
                                    <td className="px-3 py-2 text-right text-emerald-400 font-medium">{r.orders > 0 ? fmt(r.orders) : '—'}</td>
                                    <td className="px-3 py-2 text-right text-emerald-400 font-medium">{r.revenue > 0 ? money(r.revenue) : '—'}</td>
                                  </tr>
                                );
                              })}
                            </Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          );
        })()}

        {/* SESSIONS */}
        {tab === 'sessions' && (
          <div className="bg-gray-900 rounded-xl border border-gray-800 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left border-b border-gray-800">
                    <th className="px-3 py-2.5 text-xs font-medium text-gray-500">Time</th>
                    <th className="px-3 py-2.5 text-xs font-medium text-gray-500">Source</th>
                    <th className="px-3 py-2.5 text-xs font-medium text-gray-500">Geo</th>
                    <th className="px-3 py-2.5 text-xs font-medium text-gray-500">Tag</th>
                    <th className="px-3 py-2.5 text-xs font-medium text-gray-500">GCLID</th>
                    <th className="px-3 py-2.5 text-xs font-medium text-gray-500">Page</th>
                    <th className="px-3 py-2.5 text-xs font-medium text-gray-500">AMZ Clicks</th>
                    <th className="px-3 py-2.5 text-xs font-medium text-gray-500">Country</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((s, i) => (
                    <tr key={s.session_id}
                      className={`border-b border-gray-800/30 ${s.clicked_asins?.length > 0 ? 'bg-emerald-950/20' : ''} hover:bg-gray-800/30`}>
                      <td className="px-3 py-2 text-xs text-gray-500 whitespace-nowrap">{timeAgo(s.created_at)}</td>
                      <td className="px-3 py-2">
                        <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${SRC_BG[s.traffic_source] || SRC_BG.other}`}>
                          {s.traffic_source}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${REGION_BADGE[regionOfRow(s)]}`}>{REGION_LABEL[regionOfRow(s)]}</span>
                      </td>
                      <td className="px-3 py-2 font-mono text-xs text-gray-500">{s.assigned_tag}</td>
                      <td className="px-3 py-2 text-xs">
                        {s.gclid
                          ? s.gclid.startsWith('test')
                            ? <span className="text-amber-500">test</span>
                            : <span className="text-purple-400" title={s.gclid}>✓</span>
                          : <span className="text-gray-700">—</span>}
                      </td>
                      <td className="px-3 py-2 text-xs text-gray-400 max-w-[200px] truncate" title={s.landing_page}>
                        {(s.landing_page || '').replace('/best/', '')}
                      </td>
                      <td className="px-3 py-2 text-xs">
                        {s.clicked_asins?.length > 0
                          ? <div className="flex flex-col gap-0.5">
                              {s.clicked_asins.map((asin: string) => (
                                <a key={asin} href={`https://www.amazon.ae/dp/${asin}`} target="_blank" rel="noopener noreferrer"
                                  className="text-emerald-400 hover:text-emerald-300 font-mono underline">{asin}</a>
                              ))}
                            </div>
                          : <span className="text-gray-700">—</span>}
                      </td>
                      <td className="px-3 py-2 text-xs text-gray-500">{s.ip_country || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAG POOL */}
        {tab === 'tags' && (
          <>
            {/* MG4.3 (2026-08-01): program scope for the pool / utilization /
                busy views. Lets the operator trust each program's pool on its
                own instead of the AE-only aggregate. Auto-lists every program
                with a real rotation pool. */}
            <div className="flex items-center gap-2 mb-4 flex-wrap">
              <span className="text-xs text-gray-500 uppercase tracking-wide">Pool program</span>
              <select
                value={poolProgram}
                onChange={e => setPoolProgram(e.target.value)}
                className="bg-gray-800 border border-gray-700 text-sm text-gray-300 rounded-lg px-3 py-1.5 outline-none focus:border-blue-500">
                <option value="all">All rotation pools</option>
                {poolPrograms.map(p => (
                  <option key={p} value={p}>{p.toUpperCase()}</option>
                ))}
              </select>
              <span className="text-[11px] text-gray-500">scopes the Gads Pool / Utilization cards and the busy list below</span>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
              {[
                { label: 'Total Tags', value: tag_pool.length, color: '#3b82f6' },
                { label: `${poolLabel} Gads Pool`, value: `${poolBusyTags.length} busy / ${poolGadsTags.length}`, color: '#14b8a6' },
                { label: `${poolLabel} Utilization`, value: `${poolGadsTags.length > 0 ? ((poolBusyTags.length / poolGadsTags.length) * 100).toFixed(0) : 0}%`, color: '#f59e0b' },
                { label: 'Static Tags', value: tag_pool.filter(t => t.tag_type !== 'gads').length, color: '#a855f7' },
              ].map(s => (
                <div key={s.label} className="bg-gray-900 rounded-xl p-4 border border-gray-800">
                  <div className="text-xs text-gray-500 uppercase tracking-wide mb-1">{s.label}</div>
                  <div className="text-xl font-bold" style={{ color: s.color }}>{s.value}</div>
                </div>
              ))}
            </div>

            {/* MG7 (2026-07-29): rotation pools by program (AE, SA, JP, US, …). */}
            {rotationPools.length > 0 && (
              <div className="bg-gray-900 rounded-xl border border-gray-800 overflow-hidden mb-4">
                <div className="p-4 border-b border-gray-800">
                  <h2 className="text-sm font-semibold text-gray-300">Rotation pools by program</h2>
                  <span className="text-[11px] text-gray-500">gads rotation pools — stable / warming / reserve / busy. Auto-lists every program with a real pool.</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-gray-800/50 text-gray-400">
                      <tr>
                        <th className="text-left px-3 py-2">Program</th>
                        <th className="text-right px-3 py-2">Stable</th>
                        <th className="text-right px-3 py-2">Warming</th>
                        <th className="text-right px-3 py-2">Reserve</th>
                        <th className="text-right px-3 py-2">Busy</th>
                        <th className="text-right px-3 py-2">Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rotationPools.map(p => (
                        // MG4.3: highlight the row matching the selected pool scope.
                        <tr key={p.program}
                          className={`border-t border-gray-800 cursor-pointer hover:bg-gray-800/40 ${poolProgram === p.program ? 'bg-blue-900/20' : ''}`}
                          onClick={() => setPoolProgram(poolProgram === p.program ? 'all' : p.program)}>
                          <td className="px-3 py-2 font-mono uppercase text-teal-400">{p.program}</td>
                          <td className="px-3 py-2 text-right text-emerald-300">{p.stable}</td>
                          <td className="px-3 py-2 text-right text-blue-300">{p.warming}</td>
                          <td className="px-3 py-2 text-right text-gray-400">{p.reserve}</td>
                          <td className="px-3 py-2 text-right text-amber-300">{p.busy}</td>
                          <td className="px-3 py-2 text-right text-gray-300 font-semibold">{p.total}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {poolBusyTags.length > 0 && (
              <div className="bg-gray-900 rounded-xl p-5 border border-gray-800 mb-4">
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-sm font-semibold text-gray-400">Currently busy ({poolBusyTags.length})</h2>
                  <span className="text-[10px] text-amber-400 italic">Stable tags after ASIN clickout: hold extends to 24h (rolling)</span>
                </div>
                <div className="space-y-1.5">
                  {poolBusyTags.map(t => {
                    // GEOS1: detect ASIN-extended hold. The base hold is 4h
                    // (TAG_HOLD_HOURS); the ASIN extension is 24h. If the gap
                    // between assigned_at and expires_at is > 6h, the tag was
                    // extended via logAsinClick.
                    const wasExtended = t.assigned_at && t.expires_at
                      ? (new Date(t.expires_at).getTime() - new Date(t.assigned_at).getTime()) > 6 * 60 * 60 * 1000
                      : false;
                    const isExpired = !!(t.expires_at && new Date(t.expires_at) < new Date());
                    return (
                      <div key={t.tag_id} className="flex items-center gap-4 text-sm flex-wrap">
                        <span className="font-mono text-xs text-teal-400 w-36">{t.tag_id}</span>
                        <span className="text-[9px] px-1 py-0.5 rounded bg-gray-800 text-gray-400 font-mono uppercase">{t.program || 'ae'}</span>
                        {t.is_stable ? (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-900/60 text-emerald-300 font-medium">stable</span>
                        ) : t.seeding_cohort ? (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-900/60 text-blue-300 font-medium">cohort</span>
                        ) : (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-800 text-gray-400 font-medium">reserve</span>
                        )}
                        <span className="text-gray-500 text-xs">{t.assigned_at ? timeAgo(t.assigned_at) : '—'}</span>
                        <span className="text-xs">
                          {isExpired
                            ? <span className="text-red-400">expired — cron will release</span>
                            : t.expires_at
                              ? <span className="text-gray-600">expires in {timeUntil(t.expires_at)}
                                  {wasExtended && t.is_stable && <span className="text-amber-400 text-[10px] ml-1">(ext: ASIN clickout)</span>}
                                </span>
                              : '—'}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <p className="text-[11px] text-gray-500 mt-3 italic">Stable = ≥4 cumulative orders, 24h rolling hold on clickout. Cohort = seeding, fixed 4h. Reserve idle until promoted.</p>
              </div>
            )}

            <div className="bg-gray-900 rounded-xl p-5 border border-gray-800 mb-4">
              <h2 className="text-sm font-semibold text-gray-400 mb-3">Tag allocation</h2>
              <div className="flex flex-wrap gap-3">
                {Object.entries(tag_pool.reduce((acc: Record<string, number>, t) => {
                  acc[t.tag_type] = (acc[t.tag_type] || 0) + 1;
                  return acc;
                }, {})).sort((a, b) => b[1] - a[1]).map(([type, count]) => (
                  <div key={type} className="flex items-center gap-2">
                    <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${SRC_BG[type] || SRC_BG.other}`}>{type}</span>
                    <span className="text-sm text-gray-400">{count}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* GEOS1 v2: By-Program panel — one row per Amazon Associates
                program. Driven by ALL_PROGRAMS array so adding a new
                program in lib/geo-config.ts auto-appears here. */}
            {by_program && (
              <div className="bg-gray-900 rounded-xl border border-gray-800 overflow-hidden">
                <div className="p-4 border-b border-gray-800 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-gray-300">By Program ({ALL_PROGRAMS.length} Amazon Associates accounts)</h2>
                  <span className="text-[11px] text-gray-500">Sessions + clicks reflect current filter</span>
                </div>
                <table className="w-full text-xs">
                  <thead className="bg-gray-800/50 text-gray-400">
                    <tr>
                      <th className="text-left px-3 py-2">Program</th>
                      <th className="text-left px-3 py-2">Group</th>
                      <th className="text-left px-3 py-2">Domain</th>
                      <th className="text-left px-3 py-2">Default Tag</th>
                      <th className="text-right px-3 py-2">Tags</th>
                      <th className="text-right px-3 py-2">Sessions</th>
                      <th className="text-right px-3 py-2">AMZ Clicks</th>
                      <th className="text-right px-3 py-2">CR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-800/60 text-gray-300">
                    {ALL_PROGRAMS.map(prog => {
                      const row = by_program[prog];
                      if (!row) return null;
                      const cr = row.sessions > 0 ? `${((row.clicks / row.sessions) * 100).toFixed(1)}%` : '—';
                      const groupBadge =
                        row.group === 'gulf' ? 'bg-emerald-900/60 text-emerald-300'
                        : row.group === 'europe' ? 'bg-blue-900/60 text-blue-300'
                        : 'bg-purple-900/60 text-purple-300';
                      return (
                        <tr key={prog} className="hover:bg-gray-800/40">
                          <td className="px-3 py-2 font-mono text-white uppercase">{prog}</td>
                          <td className="px-3 py-2"><span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${groupBadge}`}>{row.group === 'international' ? 'INTL' : row.group === 'europe' ? 'EU' : 'GULF'}</span></td>
                          <td className="px-3 py-2 text-gray-400">{row.amazonDomain}</td>
                          <td className="px-3 py-2 font-mono text-gray-500">{prog === 'ae' ? <span className="italic text-gray-600">(rotation pool + statics)</span> : row.defaultTag}</td>
                          <td className="px-3 py-2 text-right text-teal-400 font-medium">{row.tags}</td>
                          <td className="px-3 py-2 text-right text-blue-400 font-medium">{row.sessions}</td>
                          <td className="px-3 py-2 text-right text-emerald-400 font-medium">{row.clicks}</td>
                          <td className="px-3 py-2 text-right text-amber-400">{cr}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {/* USERS */}
        {tab === 'users' && data.users && (
          <>
            {/* User summary cards */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-6">
              {[
                { label: 'Unique Users', value: data.user_summary.total_users, color: '#3b82f6' },
                { label: 'New', value: data.user_summary.new_users, color: '#10b981' },
                { label: 'Returning', value: data.user_summary.returning_users, color: '#a855f7' },
                { label: 'Avg Sessions', value: data.user_summary.avg_sessions, color: '#f59e0b' },
                { label: 'Cross-Source', value: data.user_summary.cross_source_users, color: '#ec4899' },
              ].map(s => (
                <div key={s.label} className="bg-gray-900 rounded-xl p-4 border border-gray-800">
                  <div className="text-xs text-gray-500 uppercase tracking-wide mb-1">{s.label}</div>
                  <div className="text-xl font-bold" style={{ color: s.color }}>{s.value}</div>
                </div>
              ))}
            </div>

            {/* Click rates comparison */}
            <div className="grid grid-cols-2 gap-3 mb-6">
              <div className="bg-gray-900 rounded-xl p-4 border border-gray-800">
                <div className="text-xs text-gray-500 uppercase tracking-wide mb-1">New User Click Rate</div>
                <div className="text-xl font-bold text-emerald-400">{data.user_summary.new_click_rate}%</div>
              </div>
              <div className="bg-gray-900 rounded-xl p-4 border border-gray-800">
                <div className="text-xs text-gray-500 uppercase tracking-wide mb-1">Returning User Click Rate</div>
                <div className="text-xl font-bold text-purple-400">{data.user_summary.returning_click_rate}%</div>
              </div>
            </div>

            {/* GCLID carryover insight */}
            {data.user_summary.cross_source_users > 0 && (
              <div className="bg-gray-900 rounded-xl p-5 border border-pink-900/30 mb-6">
                <h2 className="text-sm font-semibold text-pink-400 mb-2">GCLID Carryover Potential</h2>
                <p className="text-sm text-gray-400">
                  <span className="text-white font-medium">{data.user_summary.cross_source_users}</span> users arrived via multiple sources (e.g., Google Ads first, then direct return).
                  These users can inherit their original GCLID for attribution even on return visits without ads.
                </p>
              </div>
            )}

            {/* User list table */}
            <div className="bg-gray-900 rounded-xl border border-gray-800 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left border-b border-gray-800">
                      <th className="px-3 py-2.5 text-xs font-medium text-gray-500">#</th>
                      <th className="px-3 py-2.5 text-xs font-medium text-gray-500">User</th>
                      <th className="px-3 py-2.5 text-xs font-medium text-gray-500">Geo</th>
                      <th className="px-3 py-2.5 text-xs font-medium text-gray-500">Sessions</th>
                      <th className="px-3 py-2.5 text-xs font-medium text-gray-500">Sources</th>
                      <th className="px-3 py-2.5 text-xs font-medium text-gray-500">GCLID</th>
                      <th className="px-3 py-2.5 text-xs font-medium text-gray-500">AMZ Clicks</th>
                      <th className="px-3 py-2.5 text-xs font-medium text-gray-500">Pages</th>
                      <th className="px-3 py-2.5 text-xs font-medium text-gray-500">First Seen</th>
                      <th className="px-3 py-2.5 text-xs font-medium text-gray-500">Last Seen</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.users.map((u, idx) => (
                      <>
                        <tr key={u.user_id}
                          onClick={() => setExpandedUser(expandedUser === u.user_id ? null : u.user_id)}
                          className={`border-b border-gray-800/30 cursor-pointer transition-colors ${expandedUser === u.user_id ? 'bg-gray-800/50' : 'hover:bg-gray-800/30'} ${u.is_returning ? 'bg-purple-950/10' : ''} ${u.total_asin_clicks > 0 ? 'bg-emerald-950/10' : ''}`}>
                          <td className="px-3 py-2 text-xs text-gray-600">{idx + 1}</td>
                          <td className="px-3 py-2 font-mono text-xs text-blue-400" title={u.user_id}>
                            {u.user_id.substring(0, 6)}
                          </td>
                          <td className="px-3 py-2 text-xs">
                            <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-medium ${REGION_BADGE[regionOfRow({ region: u.region, ip_country: u.primary_country })]}`}>{REGION_LABEL[regionOfRow({ region: u.region, ip_country: u.primary_country })]}</span>
                            <span className="text-gray-500 ml-1">{u.primary_country || '—'}</span>
                          </td>
                          <td className="px-3 py-2">
                            <span className={`font-bold ${u.is_returning ? 'text-purple-400' : 'text-gray-400'}`}>
                              {u.sessions}{u.is_returning ? ' ↩' : ''}
                            </span>
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex gap-1 flex-wrap">
                              {u.sources.map(src => (
                                <span key={src} className={`inline-block px-1.5 py-0.5 rounded text-xs ${SRC_BG[src] || SRC_BG.other}`}>
                                  {src}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-xs">
                            {u.has_gclid
                              ? <span className="text-purple-400" title={`${u.gclid_sessions} session(s) with GCLID`}>✓ {u.gclid_sessions > 1 ? `×${u.gclid_sessions}` : ''}</span>
                              : <span className="text-gray-700">—</span>}
                          </td>
                          <td className="px-3 py-2 text-xs">
                            {u.total_asin_clicks > 0
                              ? <span className="text-emerald-400 font-bold">{u.total_asin_clicks}</span>
                              : <span className="text-gray-700">—</span>}
                          </td>
                          <td className="px-3 py-2 text-xs text-gray-400">
                            {u.pages.length > 2
                              ? <span title={u.pages.join(', ')}>{u.pages.length} pages</span>
                              : u.pages.map(p => p.replace('/best/', '')).join(', ')}
                          </td>
                          <td className="px-3 py-2 text-xs text-gray-500 whitespace-nowrap">{timeAgo(u.first_seen)}</td>
                          <td className="px-3 py-2 text-xs text-gray-500 whitespace-nowrap">{timeAgo(u.last_seen)}</td>
                        </tr>
                        {/* Expanded session details */}
                        {expandedUser === u.user_id && u.session_details && (
                          <tr key={`${u.user_id}-details`}>
                            <td colSpan={10} className="px-0 py-0">
                              <div className="bg-gray-950 border-l-2 border-blue-500 mx-3 my-2 rounded-lg overflow-hidden">
                                <div className="px-4 py-2 text-xs font-medium text-gray-400 border-b border-gray-800">
                                  Journey for <span className="text-blue-400 font-mono">{u.user_id.substring(0, 6)}</span> — {u.session_details.length} session{u.session_details.length > 1 ? 's' : ''}
                                </div>
                                {u.session_details
                                  .sort((a: any, b: any) => a.created_at.localeCompare(b.created_at))
                                  .map((sd: any, si: number) => (
                                  <div key={si} className="flex items-center gap-3 px-4 py-2 border-b border-gray-900/50 text-xs">
                                    <span className="text-gray-600 w-5">{si + 1}.</span>
                                    <span className="text-gray-500 w-20 whitespace-nowrap">{timeAgo(sd.created_at)}</span>
                                    <span className={`inline-block px-1.5 py-0.5 rounded w-12 text-center ${SRC_BG[sd.traffic_source] || SRC_BG.other}`}>
                                      {sd.traffic_source}
                                    </span>
                                    <span className="text-gray-400 flex-grow">
                                      {(sd.landing_page || '').replace('/best/', '')}
                                    </span>
                                    <span className="text-gray-600 font-mono w-24 text-right">{sd.assigned_tag?.replace('twnrae', '').replace('-21', '') || '—'}</span>
                                    {sd.has_gclid && <span className="text-purple-400">🔑</span>}
                                    {sd.clicked_asins.length > 0 && (
                                      <span className="text-emerald-400" title={sd.clicked_asins.join(', ')}>
                                        {sd.clicked_asins.length} click{sd.clicked_asins.length > 1 ? 's' : ''}
                                      </span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </td>
                          </tr>
                        )}
                      </>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Footer */}
      <div className="border-t border-gray-800 px-4 py-3 text-center text-xs text-gray-600">
        {new URL(CONFIG.siteUrl).hostname} tracking · Rollback: c27338c · <button onClick={() => { localStorage.removeItem('tw_admin_key'); setAuthenticated(false); }} className="text-gray-500 hover:text-white">Logout</button>
      </div>
    </div>
  );
}
