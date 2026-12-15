// ============================================================================
// gen-home-categories.mjs — HOME 2, 2026-11-29 (owner: "mini sections with our categories, ~7
// buying-guide links each, cover all categories + subcats, from the homepages").
// READ-ONLY. Writes lib/home-categories.generated.json = per locale, per shopping THEME (sub-category set),
// up to PER_GROUP /best picks (slug + native name). The home imports it statically → 0 DB per visitor.
//
// A pick must be (same gates the pages use, measured here):
//   • ranked for that locale: sitemap_top_slugs.rk (en, pt, EU) | seo_index_allowlist.score active (ar, ja)
//   • indexable content: en → keywords.qa_guide; others → keyword_translations(locale) noun + qa_guide
//   • categorized (keywords.category_id → categories.slug in MAIN_GROUPS), not a "-spc" slug
//   • >= MIN_PRODUCTS keyword_products in the locale's MAIN market
// Order inside a group: rank order, but subcategories take turns (covers strollers, garden, sports …).
// Usage: node scripts/gen-home-categories.mjs [--print]
// ============================================================================
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const OUT = join(ROOT, 'lib', 'home-categories.generated.json');

const PER_GROUP = 7;
const CANDIDATES_PER_GROUP = 16; // checked for products, best PER_GROUP kept
const MIN_GROUP = 3; // a group with fewer picks is left out for that locale
const MIN_PRODUCTS = 5;
const RANK_DEPTH = 2000; // ranked rows read per locale

const LOCALES = ['en', 'ar', 'ja', 'pt', 'de', 'es', 'fr', 'it', 'nl', 'pl', 'sv'];
const ALLOWLIST_LOCALES = ['ar', 'ja'];
const MAIN_MARKET = { en: 'ae', ar: 'ae', ja: 'jp', pt: 'br', de: 'de', es: 'es', fr: 'fr', it: 'it', nl: 'nl', pl: 'pl', sv: 'se' };

// Shopping THEMES (owner: babies/strollers, sports, garden … each visible) → subcategory slugs.
// fashion (bags-backpacks …) left out for now: that category holds misfiled rows (charcoal bags,
// vacuum bags, eye cream) until AGT 1's category fix — re-add the 'fashion' theme after it.
const MAIN_GROUPS = {
  baby: ['baby-kids', 'toys'],
  sports: ['fitness-sports'],
  garden: ['garden-outdoor', 'power-tools'],
  kitchen: ['kitchen-appliances', 'coffee-tea'],
  appliances: ['large-appliances', 'vacuum-cleaners', 'laundry', 'climate-control'],
  tech: ['phones-accessories', 'laptops', 'tablets', 'watches-wearables', 'computer-accessories', 'monitors', 'printers', 'desktops'],
  tvaudio: ['tv-projectors', 'speakers-audio', 'headphones-earbuds'],
  beauty: ['skincare', 'makeup', 'hair-care-styling', 'personal-care', 'perfumes-fragrances'],
  hobbies: ['gaming', 'cameras-photography', 'musical-instruments'],
  home: ['furniture', 'bathroom', 'lighting', 'smart-home'],
};
const SUB_TO_GROUP = Object.fromEntries(Object.entries(MAIN_GROUPS).flatMap(([g, subs]) => subs.map((s) => [s, g])));

// Known bad stored nouns (same list as gen-home-featured.mjs).
const EXCLUDE = new Set(['ja:roborock-vacuum-cleaners', 'ja:hair-straightener', 'sv:macbook-air']);

const titleCase = (s) => s.replace(/\s+/g, ' ').trim().split(' ').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');

function loadEnv() {
  const txt = readFileSync(join(ROOT, '.env.local'), 'utf8');
  const get = (k) => { const m = txt.match(new RegExp('^' + k + '=(.*)$', 'm')); return m ? m[1].trim().replace(/^["']|["']$/g, '') : undefined; };
  const url = get('NEXT_PUBLIC_SUPABASE_URL') || get('SUPABASE_URL');
  const key = get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY in .env.local');
  return { url: url.replace(/\/$/, ''), key };
}
const { url: SB_URL, key: SB_KEY } = loadEnv();
let calls = 0;
async function rest(path) {
  calls++;
  const res = await fetch(`${SB_URL}/rest/v1/${path}`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, Accept: 'application/json' } });
  if (!res.ok) throw new Error(`REST ${res.status} for ${path.slice(0, 120)}: ${await res.text()}`);
  return res.json();
}
const inList = (vals) => `(${vals.join(',')})`;
const chunks = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };

async function ranked(locale) {
  const out = [];
  for (let off = 0; off < RANK_DEPTH; off += 1000) {
    const rows = ALLOWLIST_LOCALES.includes(locale)
      ? await rest(`seo_index_allowlist?select=slug&locale=eq.${locale}&active=is.true&order=score.desc.nullslast,slug.asc&limit=1000&offset=${off}`)
      : await rest(`sitemap_top_slugs?select=slug&locale=eq.${locale}&order=rk.asc,slug.asc&limit=1000&offset=${off}`);
    out.push(...rows.map((r) => r.slug));
    if (rows.length < 1000) break;
  }
  return out.filter((s) => !s.includes('-spc'));
}

async function main() {
  const cats = await rest('categories?select=id,slug');
  const catSlug = new Map(cats.map((c) => [c.id, c.slug]));
  const result = {};
  for (const locale of LOCALES) {
    const order = await ranked(locale);
    // keywords: id, slug, category, en text, en BYG
    const kw = new Map();
    for (const part of chunks(order, 150)) {
      const rows = await rest(`keywords?select=id,slug,keyword_text,category_id,qa_guide_present:qa_guide&slug=in.${inList(part)}`);
      for (const r of rows) kw.set(r.slug, r);
    }
    // native nouns + BYG for non-en
    const tr = new Map();
    if (locale !== 'en') {
      const ids = [...kw.values()].map((k) => k.id);
      for (const part of chunks(ids, 150)) {
        const rows = await rest(`keyword_translations?select=keyword_id,keyword_text&locale=eq.${locale}&qa_guide=not.is.null&keyword_id=in.${inList(part)}`);
        for (const r of rows) if (r.keyword_text && r.keyword_text.trim()) tr.set(r.keyword_id, r.keyword_text.trim());
      }
    }
    // candidates per group (rank order, subcats take turns)
    const perGroupSub = {};
    const seenName = new Set();
    for (const slug of order) {
      const k = kw.get(slug);
      if (!k || EXCLUDE.has(`${locale}:${slug}`)) continue;
      const sub = catSlug.get(k.category_id);
      const group = SUB_TO_GROUP[sub];
      if (!group) continue;
      const name = locale === 'en' ? (k.qa_guide_present ? titleCase(k.keyword_text || '') : '') : tr.get(k.id) || '';
      if (!name) continue;
      // variety: one pick per product TYPE in a theme, so 4 treadmill variants don't fill Sports.
      // Head noun: Arabic → first two words (noun comes first: "أجهزة المشي …"); other spaced
      // languages → last word, plural s/es dropped; unspaced (ja) → last 3 characters.
      const words = name.toLocaleLowerCase().replace(/[0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
      const last = words[words.length - 1] || '';
      const head = locale === 'ar'
        ? words.slice(0, 2).join(' ')
        : locale === 'ja' ? last.slice(-3) : last.replace(/(es|s)$/, '');
      const nk = `${group}|${head}`;
      if (seenName.has(nk)) continue; // same noun twice (e.g. two slugs with one native noun)
      seenName.add(nk);
      ((perGroupSub[group] ??= {})[sub] ??= []).push({ id: k.id, slug, name, sub });
    }
    const candidates = {};
    for (const [group, subs] of Object.entries(perGroupSub)) {
      const lists = Object.values(subs);
      const picked = [];
      for (let r = 0; picked.length < CANDIDATES_PER_GROUP; r++) {
        let added = false;
        for (const l of lists) if (l[r] && picked.length < CANDIDATES_PER_GROUP) { picked.push(l[r]); added = true; }
        if (!added) break;
      }
      candidates[group] = picked;
    }
    // product floor in the main market, only for candidates
    const allIds = Object.values(candidates).flat().map((c) => c.id);
    const n = new Map();
    for (const part of chunks(allIds, 100)) {
      const rows = await rest(`keyword_products?select=keyword_id&marketplace=eq.${MAIN_MARKET[locale]}&keyword_id=in.${inList(part)}`);
      for (const r of rows) n.set(r.keyword_id, (n.get(r.keyword_id) || 0) + 1);
    }
    const groups = [];
    for (const group of Object.keys(MAIN_GROUPS)) {
      const items = (candidates[group] || []).filter((c) => (n.get(c.id) || 0) >= MIN_PRODUCTS).slice(0, PER_GROUP).map(({ slug, name, sub }) => ({ slug, name, sub }));
      if (items.length >= MIN_GROUP) groups.push({ group, items });
    }
    result[locale] = groups;
    console.log(`${locale}: ${groups.map((g) => `${g.group}=${g.items.length}`).join(' ')}`);
  }
  const json = JSON.stringify(result, null, 1) + '\n';
  if (process.argv.includes('--print')) console.log(json);
  else { writeFileSync(OUT, json); console.log(`wrote ${OUT}`); }
  console.log(`REST calls: ${calls}`);
}
main().catch((e) => { console.error(e.message || e); process.exit(1); });
