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
//   2. count failures: fetch-cache's 'Failed to revalidate tag <tag>' warning is captured per request
//      (AsyncLocalStorage, so concurrent requests never mix) and returned as failed / failedTags;
//   3. after a 429 the remaining calls would be silent no-ops anyway, so they are not sent and are reported
//      as skipped (rateLimited: true).
// Callers: `complete` is true only when every call was sent and none failed. `ok` keeps its old meaning
// (request accepted) so existing callers are unchanged; a caller that must know uses `complete`.
import { AsyncLocalStorage } from 'node:async_hooks';
import { NextRequest, NextResponse } from 'next/server';
import { revalidatePath, revalidateTag } from 'next/cache';
import { staticGenerationAsyncStorage } from 'next/dist/client/components/static-generation-async-storage.external';
import { bestPageCopies, catalogTag, catalogCopyTag, isKnownLocale, isKnownMarket } from '@/lib/cache-tags';

export const dynamic = 'force-dynamic';
// Bounded fan-out takes longer than the old all-at-once burst; allow up to 60 s per request.
export const maxDuration = 60;

const CONCURRENCY = Math.max(1, Math.min(32, Number(process.env.REVALIDATE_CONCURRENCY) || 8));
const FAIL_PREFIX = 'Failed to revalidate tag ';
const MAX_LISTED = 200; // cap the failedTags / skipped lists in the response

interface FailureLog { failed: string[]; rateLimited: boolean }
const failureLog = new AsyncLocalStorage<FailureLog>();

// Patch console.warn ONCE per server instance: record fetch-cache failures for the request that caused
// them, then print as before (the log line is unchanged).
const g = globalThis as unknown as { __revalidateWarnPatched?: boolean };
if (!g.__revalidateWarnPatched) {
  g.__revalidateWarnPatched = true;
  const origWarn = console.warn.bind(console);
  console.warn = (...args: unknown[]) => {
    const first = args[0];
    const log = failureLog.getStore();
    if (log && typeof first === 'string' && first.startsWith(FAIL_PREFIX)) {
      log.failed.push(first.slice(FAIL_PREFIX.length));
      if (args.some((a) => a instanceof Error && /status 429/.test(a.message))) log.rateLimited = true;
    }
    origWarn(...args);
  };
}

type Call = { kind: 'path' | 'tag'; value: string };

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
  const calls: Call[] = [];
  const revalidated: string[] = [];
  for (const slug of clean) {
    if (!scoped) {
      // Legacy public paths — no longer hold a cache entry after per-geo-static
      // (every /best request is rewritten), but revalidating them is a harmless
      // no-op and keeps us safe if any non-rewritten fallback is ever reintroduced.
      for (const prefix of LOCALE_PREFIXES) {
        const path = prefix ? `/${prefix}/best/${slug}` : `/best/${slug}`;
        calls.push({ kind: 'path', value: path });
        revalidated.push(path);
      }
    }
    // 2026-08-30: the REAL cache entries — the internal per-market static variants
    // /<locale>/best/<market>/<slug> that middleware rewrites to.
    // 2026-09-23: only the copies in scope (all of them when unscoped), plus the
    // matching per-copy data tag so that copy's products data re-reads too.
    for (const copy of bestPageCopies(slug, { locale, market })) {
      calls.push({ kind: 'path', value: copy.path });
      revalidated.push(copy.path);
      if (scoped) calls.push({ kind: 'tag', value: catalogCopyTag(slug, copy.market, copy.locale) });
    }
    // 2026-08-25 (rerank-11): unscoped = purge the shared tag (every copy's data +
    // the /api/catalog cache), exactly as before.
    if (!scoped) calls.push({ kind: 'tag', value: catalogTag(slug) });
  }

  const log: FailureLog = { failed: [], rateLimited: false };
  let sent = 0;
  let throttled = true;
  await failureLog.run(log, async () => {
    for (let i = 0; i < calls.length; i += CONCURRENCY) {
      if (log.rateLimited) break; // the rest would be silent no-ops inside fetch-cache
      for (const c of calls.slice(i, i + CONCURRENCY)) {
        if (c.kind === 'path') revalidatePath(c.value);
        else revalidateTag(c.value);
        sent++;
      }
      // Wait for this group's cache-service fetches before opening more sockets. No store → cannot
      // wait: fall back to the old unbounded behaviour (reported as throttled:false).
      if (!(await waitPending())) throttled = false;
    }
  });
  const skipped = calls.slice(sent).map((c) => c.value);

  return NextResponse.json({
    ok: true,
    complete: log.failed.length === 0 && skipped.length === 0,
    scope: scoped ? { locale: locale ?? 'all', market: market ?? 'all' } : 'all',
    slugs: clean.length,
    paths: revalidated.length,
    calls: calls.length,
    sent,
    failed: log.failed.length,
    failedTags: log.failed.slice(0, MAX_LISTED),
    rateLimited: log.rateLimited,
    skipped: skipped.length,
    skippedTags: skipped.slice(0, MAX_LISTED),
    concurrency: CONCURRENCY,
    throttled,
    revalidated,
    timestamp: new Date().toISOString(),
  });
}
