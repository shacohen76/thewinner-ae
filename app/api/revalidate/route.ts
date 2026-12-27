// ============================================
// On-demand ISR revalidation — /api/revalidate
// ============================================
// Created: 2026-08-19 (rerank rollout).
// WHY: /best/[slug]/page.tsx has `revalidate = 604800` (7-day ISR). After a rerank
// migrate updates keyword_products.rank in Supabase, the cached pages keep serving
// the OLD order for up to 7 days. This endpoint lets the rerank pipeline (or an
// admin) force-regenerate specific /best/<slug> pages immediately, so a reranked
// order becomes visible within seconds instead of waiting out the cache.
//
// AUTH: Bearer <REVALIDATE_SECRET> (falls back to CRON_SECRET), same pattern as the
// existing cron routes. Set REVALIDATE_SECRET in the Vercel project env.
//
// USAGE:
//   curl -X POST https://thewinners.ae/api/revalidate \
//     -H "Authorization: Bearer $REVALIDATE_SECRET" \
//     -H "Content-Type: application/json" \
//     -d '{"slugs":["nokia-phone","air-fryer"]}'
//   (single: {"slug":"nokia-phone"})  ·  (also localizes /ar and /ja variants)
//   Scoped (2026-09-23): add "locale" and/or "market" to refresh only those copies:
//     -d '{"slugs":["air-fryers"],"locale":"ja"}'        → ja/jp copy only
//     -d '{"slugs":["air-fryers"],"locale":"en","market":"us"}' → en/us copy only
// ============================================

// ── 2026-12-22 (PKW 1 — EMFILE fix: bounded fan-out + failure counts) ───────
// OBSERVED (Vercel runtime logs, 12-20 20:22–20:32Z): 2,470 'Failed to revalidate tag … [TypeError: fetch
// failed] [cause: AggregateError EMFILE]' warnings in 10 min, plus 'Request failed with status 429.' at 15:10Z.
// HOW (Next 14.2.0 source, node_modules/next/dist): every revalidatePath()/revalidateTag() call starts ONE
// fetch to the cache service immediately (server/web/spec-extension/revalidate.js → incrementalCache
// .revalidateTag → lib/incremental-cache/fetch-cache.js), with no limit. One POST of 50 slugs × ~23–34 calls
// each = 1,150–1,700 sockets opened at once → EMFILE. fetch-cache CATCHES each failure and only console.warns,
// so this route used to answer ok:true while some tags were never revalidated. After one 429, fetch-cache also
// SKIPS every later tag silently (module-level rateLimitedUntil) until retry-after passes.
// FIX (no other behaviour change — same paths, same tags, same order):
//   1. run the calls in groups of REVALIDATE_CONCURRENCY (default 8) and wait for each group's fetches
//      (Next's own store.pendingRevalidates) before starting the next;
// 2026-12-25 (follow-up, lib/revalidate-fanout.ts): failures are no longer counted from warnings, because a blocked
// instance skips calls WITHOUT a warning. The route now counts confirmed responses, paces itself
// (REVALIDATE_RATE calls per second), waits out a 429 and repeats what is missing while time is left.
// Callers: `complete` is true only when the cache service confirmed EVERY call. `ok` keeps its old meaning
// (request accepted) so existing callers are unchanged; a caller that must know uses `complete`.
import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath, revalidateTag } from 'next/cache';
import { staticGenerationAsyncStorage } from 'next/dist/client/components/static-generation-async-storage.external';
import { runFanout, type FanoutCall } from '@/lib/revalidate-fanout';
import { bestPageCopies, catalogTag, catalogCopyTag, isKnownLocale, isKnownMarket } from '@/lib/cache-tags';

export const dynamic = 'force-dynamic';
// Bounded fan-out takes longer than the old all-at-once burst; allow up to 60 s per request.
export const maxDuration = 60;

const CONCURRENCY = Math.max(1, Math.min(32, Number(process.env.REVALIDATE_CONCURRENCY) || 8));
const RATE = Math.max(1, Math.min(200, Number(process.env.REVALIDATE_RATE) || 80)); // calls/s; team limit 200 (Pro), shared by all callers
const RETRY_PAUSE_MS = 11_000; // docs: wait at least 10 s after a 429
const BUDGET_MS = 25_000;      // answer in < 30 s: on 12-25, 5 of 168 calls hung and were cut at 30.0 s (cause not verified)
const MAX_LISTED = 200;        // cap the failedTags list in the response

// The cache tag Next sends: revalidatePath(p) → _N_T_<p>, revalidateTag(t) → t.
const pathCall = (path: string): FanoutCall => ({ tag: `_N_T_${path}`, run: () => revalidatePath(path) });
const tagCall = (tag: string): FanoutCall => ({ tag, run: () => revalidateTag(tag) });

async function waitPending(): Promise<boolean> {
  const store = staticGenerationAsyncStorage.getStore();
  if (!store) return false;
  await Promise.all(Object.values(store.pendingRevalidates ?? {}));
  return true;
}

// '' = default (public /best/<slug>); localized variants live under /ar and /ja.
const LOCALE_PREFIXES = ['', 'ar', 'ja'];

// ── 2026-08-30 (per-geo-static revalidation fix) ────────────────────────────
// BUG THIS FIXES: since feat/per-geo-static-best (2026-08-26), middleware rewrites
// the public /best/<slug> to an INTERNAL /<locale>/best/<market>/<slug>, and Next
// caches one static ISR variant PER (locale × market × slug). This endpoint,
// written before that change, only revalidatePath'd the OLD public paths
// (/best/<slug>, /ar/..., /ja/...) — which no longer have a cache entry (every
// request is rewritten). Result: keyword_products updates (incl. the AE rerank
// rollback) did NOT propagate to the live per-market pages until the 7-day ISR
// window lapsed, and crawlers (pinned to the 'ae' market) kept indexing the stale
// catalog. FIX: revalidatePath the actual internal per-market paths below.
// Markets + locales come straight from geo-config/routing so this can't drift.
// (2026-09-23: the copies list moved to lib/cache-tags.ts → bestPageCopies.)
//
// ── 2026-09-23 (scoped refresh signals — Vercel cost fix) ───────────────────
// Optional `locale` and/or `market` in the body narrow the refresh to ONLY those
// copies (e.g. {"slugs":[...],"locale":"ja"} marks just the ja/jp copy instead of
// all ~19). Without them the behaviour is exactly as before (every copy + the
// shared data tag). A marked copy costs nothing until its next visitor triggers
// one rebuild.

export async function POST(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  const secret = process.env.REVALIDATE_SECRET || process.env.CRON_SECRET;
  if (!secret || authHeader !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: { slug?: string; slugs?: string[]; locale?: string; market?: string } = {};
  try {
    body = await request.json();
  } catch {
    // fall through to the empty-slugs guard below
  }

  const slugs = Array.isArray(body.slugs)
    ? body.slugs
    : typeof body.slug === 'string'
      ? [body.slug]
      : [];

  const clean = slugs
    .map((s) => String(s).trim())
    .filter((s) => s.length > 0 && !s.includes('/'));

  if (clean.length === 0) {
    return NextResponse.json(
      { error: 'Provide a non-empty "slug" or "slugs" array' },
      { status: 400 },
    );
  }

  // 2026-09-23: optional scope. Unknown values are rejected (a typo must not
  // silently refresh nothing — or everything).
  const locale = typeof body.locale === 'string' && body.locale ? body.locale : undefined;
  const market = typeof body.market === 'string' && body.market ? body.market : undefined;
  if (locale && !isKnownLocale(locale)) {
    return NextResponse.json({ error: `Unknown locale "${locale}"` }, { status: 400 });
  }
  if (market && !isKnownMarket(market)) {
    return NextResponse.json({ error: `Unknown market "${market}"` }, { status: 400 });
  }
  const scoped = !!(locale || market);

  // Same calls, same order as before — now collected first, then run in bounded groups (see header).
  const calls: FanoutCall[] = [];
  const revalidated: string[] = [];
  for (const slug of clean) {
    if (!scoped) {
      // Legacy public paths — no longer hold a cache entry after per-geo-static
      // (every /best request is rewritten), but revalidating them is a harmless
      // no-op and keeps us safe if any non-rewritten fallback is ever reintroduced.
      for (const prefix of LOCALE_PREFIXES) {
        const path = prefix ? `/${prefix}/best/${slug}` : `/best/${slug}`;
        calls.push(pathCall(path));
        revalidated.push(path);
      }
    }
    // 2026-08-30: the REAL cache entries — the internal per-market static variants
    // /<locale>/best/<market>/<slug> that middleware rewrites to.
    // 2026-09-23: only the copies in scope (all of them when unscoped), plus the
    // matching per-copy data tag so that copy's products data re-reads too.
    for (const copy of bestPageCopies(slug, { locale, market })) {
      calls.push(pathCall(copy.path));
      revalidated.push(copy.path);
      if (scoped) calls.push(tagCall(catalogCopyTag(slug, copy.market, copy.locale)));
    }
    // 2026-08-25 (rerank-11): unscoped = purge the shared tag (every copy's data +
    // the /api/catalog cache), exactly as before.
    if (!scoped) calls.push(tagCall(catalogTag(slug)));
  }

  const r = await runFanout(calls, {
    concurrency: CONCURRENCY, ratePerSecond: RATE, retryPauseMs: RETRY_PAUSE_MS, budgetMs: BUDGET_MS, waitPending,
  });

  return NextResponse.json({
    ok: true,
    complete: r.observed && r.unconfirmed.length === 0,
    scope: scoped ? { locale: locale ?? 'all', market: market ?? 'all' } : 'all',
    slugs: clean.length,
    paths: revalidated.length,
    calls: calls.length,
    sent: calls.length - r.unconfirmed.length,
    failed: r.unconfirmed.length,
    failedTags: r.unconfirmed.slice(0, MAX_LISTED),
    rateLimited: r.rateLimited > 0,
    skipped: 0, // kept for existing callers; everything unconfirmed is in failed / failedTags
    skippedTags: [],
    rounds: r.rounds,
    observed: r.observed,
    concurrency: CONCURRENCY,
    throttled: r.throttled,
    rate: RATE,
    revalidated,
    timestamp: new Date().toISOString(),
  });
}
