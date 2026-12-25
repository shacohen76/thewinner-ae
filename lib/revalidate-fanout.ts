// ============================================
// Bounded, confirmed fan-out of revalidatePath/revalidateTag calls — used by /api/revalidate
// ============================================
// 2026-12-25 (PKW 1). Follow-up to the 2026-12-22 EMFILE fix (PR 174).
//
// DOCUMENTED LIMIT (vercel.com/docs/data-cache, "Revalidation rate limit", read 2026-12-24): revalidate calls are
// limited per SECOND per TEAM (Hobby 50, Pro 200), averaged over 30 s. Over the limit the call gets 429, the cache
// is unchanged, the functions do not throw, and on Next 14 and earlier later calls on that function instance are
// SKIPPED for 10 s without a warning.
//
// GAP IN PR 174: it counted failures (warnings). A silent skip gives no warning, so a request that landed on an
// instance blocked by the PREVIOUS request's 429 answered complete:true while nothing was refreshed.
//
// FIX: count CONFIRMATIONS instead. Next's fetch-cache sends one POST …/v1/suspense-cache/revalidate?tags=<tag> per
// call through globalThis.fetch. We watch those responses: a tag is done only when its response was ok. Whatever is
// not confirmed (429, network error, silent skip) is repeated after a pause, while time is left; the rest is
// reported. Calls are also paced (RATE per second) so one request cannot use up the team's limit by itself.
//
// No cache endpoint (local `next start`, self-hosted): Next sends no request, so nothing can be confirmed. The calls
// still run (second round) and `observed` is false.
// ============================================
import { AsyncLocalStorage } from 'node:async_hooks';

const ENDPOINT = '/v1/suspense-cache/revalidate';

interface Watch { ok: Set<string>; seen: number; limited: number; errors: number }
const watch = new AsyncLocalStorage<Watch>();

type FetchLike = typeof globalThis.fetch;
const MARK = '__revalidateWatched';

// Wrap globalThis.fetch so the revalidate responses of the CURRENT request are recorded. Next marks its own patched
// fetch with own properties (__nextPatched, __nextGetStaticStore) and patches again when they are missing, so they
// are copied. Every other fetch passes straight through, untouched.
export function installFetchWatch(): void {
  const current = globalThis.fetch as FetchLike & Record<string, unknown>;
  if (current[MARK]) return;
  const wrapped = ((input: Parameters<FetchLike>[0], init?: Parameters<FetchLike>[1]) => {
    const w = watch.getStore();
    const url = w ? (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url) : '';
    if (!w || !url.includes(ENDPOINT)) return current(input, init);
    const tag = new URL(url).searchParams.get('tags') ?? '';
    w.seen++;
    return current(input, init).then(
      (res) => {
        if (res.ok) w.ok.add(tag);
        else if (res.status === 429) w.limited++;
        else w.errors++;
        return res;
      },
      (err) => { w.errors++; throw err; },
    );
  }) as FetchLike & Record<string, unknown>;
  for (const k of Object.keys(current)) wrapped[k] = current[k];
  wrapped[MARK] = true;
  globalThis.fetch = wrapped;
}

export interface FanoutCall { tag: string; run: () => void }   // tag = the cache tag Next sends for this call
export interface FanoutOptions {
  concurrency: number;      // calls in flight at once
  ratePerSecond: number;    // calls started per second
  retryPauseMs: number;     // pause before repeating unconfirmed calls (docs: at least 10 s)
  budgetMs: number;         // stop starting work after this long
  waitPending: () => Promise<boolean>;   // resolves when the calls started so far have finished
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}
export interface FanoutResult {
  observed: boolean;        // at least one call reached the cache service
  unconfirmed: string[];    // tags not confirmed by an ok response
  rateLimited: number;      // 429 responses seen
  errors: number;           // other failures seen
  rounds: number;           // 1 = everything went through the first time
  throttled: boolean;
}

export async function runFanout(calls: FanoutCall[], o: FanoutOptions): Promise<FanoutResult> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const t0 = now();
  const w: Watch = { ok: new Set(), seen: 0, limited: 0, errors: 0 };
  let throttled = true;
  let rounds = 0;
  let todo = calls;
  installFetchWatch();
  await watch.run(w, async () => {
    while (todo.length > 0) {
      rounds++;
      for (let i = 0; i < todo.length; i += o.concurrency) {
        if (now() - t0 > o.budgetMs) break;
        const started = now();
        const limitedBefore = w.limited;
        const seenBefore = w.seen;
        const group = todo.slice(i, i + o.concurrency);
        for (const c of group) c.run();
        if (!(await o.waitPending())) throttled = false;
        // A 429 blocks this instance: the rest of the round would be skipped, so go straight to the pause.
        if (w.limited > limitedBefore) break;
        // The group sent no request at all: the instance is blocked by an earlier 429 (or, when nothing is ever seen,
        // there is no cache service here). Pause first; in round 2 with still nothing seen, just run the calls.
        if (w.seen === seenBefore && !(w.seen === 0 && rounds > 1)) break;
        const wait = (group.length * 1000) / o.ratePerSecond - (now() - started);
        if (wait > 0 && i + o.concurrency < todo.length) await sleep(wait);
      }
      todo = todo.filter((c) => !w.ok.has(c.tag));
      if (todo.length === 0) break;
      if (now() - t0 + o.retryPauseMs > o.budgetMs) break;
      if (w.seen === 0 && rounds >= 2) break;
      await sleep(o.retryPauseMs);
    }
  });
  return { observed: w.seen > 0, unconfirmed: todo.map((c) => c.tag), rateLimited: w.limited, errors: w.errors, rounds, throttled };
}
