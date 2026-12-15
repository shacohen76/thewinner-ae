// ============================================
// HomeCategoryGuides.tsx — "Buying guides by category" (HOME 2, 2026-11-29, owner request)
// ============================================
// One mini-section per shopping theme (Baby & Kids, Sports & Fitness, Garden & Tools, Kitchen …),
// ~7 /best links each, for THIS locale. Data = lib/home-categories.generated.json (built read-only by
// scripts/gen-home-categories.mjs: ranked + indexable + native noun + >= 5 products in the main
// market + one pick per product type). Each theme is "picked by" one of our writers (public/team
// photo + native role from About.team). Static: 0 DB calls. Masonry columns for a magazine feel.
// ============================================

import { Link } from '@/i18n/navigation';
import { getTranslations } from 'next-intl/server';
import data from '@/lib/home-categories.generated.json';
import { LANG_META } from '@/lib/home-anchors';
import { THEME_IMAGE, SITE } from '@/lib/home-images';

type Item = { slug: string; name: string; sub: string };
type Group = { group: string; items: Item[] };

// Theme look + which writer picks it (About-page roles: sara = Family & Kids, abdulla = Sports &
// Fitness, alex = Technology, mariam = Audio, adham = Home Appliances, fatima = Beauty & Home).
const THEME: Record<string, { icon: string; band: string; tint: string; writer: string }> = {
  baby:       { icon: '👶', band: 'from-pink-400 to-rose-500',      tint: 'bg-rose-50',    writer: 'sara' },
  sports:     { icon: '🏃', band: 'from-orange-400 to-red-500',     tint: 'bg-orange-50',  writer: 'abdulla' },
  garden:     { icon: '🌿', band: 'from-lime-500 to-green-600',     tint: 'bg-green-50',   writer: 'adham' },
  kitchen:    { icon: '☕', band: 'from-amber-500 to-orange-600',   tint: 'bg-amber-50',   writer: 'adham' },
  appliances: { icon: '🏠', band: 'from-teal-400 to-emerald-600',   tint: 'bg-teal-50',    writer: 'adham' },
  tech:       { icon: '💻', band: 'from-sky-500 to-blue-600',       tint: 'bg-sky-50',     writer: 'alex' },
  tvaudio:    { icon: '🎧', band: 'from-violet-500 to-purple-600',  tint: 'bg-violet-50',  writer: 'mariam' },
  beauty:     { icon: '✨', band: 'from-fuchsia-400 to-pink-600',   tint: 'bg-fuchsia-50', writer: 'fatima' },
  hobbies:    { icon: '🎮', band: 'from-indigo-500 to-blue-700',    tint: 'bg-indigo-50',  writer: 'alex' },
  home:       { icon: '🛋️', band: 'from-cyan-500 to-teal-600',      tint: 'bg-cyan-50',    writer: 'fatima' },
};
// Display names = the About page / byline names.
const WRITER_NAME: Record<string, string> = { alex: 'Alex', adham: 'Adam', mariam: 'Mariam', fatima: 'Noon', abdulla: 'Jean', sara: 'Sara' };

export default async function HomeCategoryGuides({ locale }: { locale: string }) {
  const groups = ((data as Record<string, Group[]>)[locale] || []).filter((g) => THEME[g.group] && g.items.length > 0);
  if (groups.length === 0) return null;
  const t = await getTranslations({ locale, namespace: 'Home' });
  const ta = await getTranslations({ locale, namespace: 'About' });
  const anchor = (LANG_META[locale] || LANG_META.en).anchor;

  return (
    <section className="relative py-20 bg-gradient-to-b from-slate-50 to-white overflow-hidden [content-visibility:auto] [contain-intrinsic-size:auto_2400px]">
      {/* slanted colour break above the section */}
      <div aria-hidden="true" className="absolute top-0 inset-x-0 h-16 bg-gradient-to-r from-yellow-300 via-pink-400 to-indigo-500 [clip-path:polygon(0_0,100%_0,100%_35%,0_100%)]" />
      <div className="relative max-w-6xl mx-auto px-4">
        <div className="mb-10 md:flex md:items-end md:justify-between gap-6">
          <div>
            <span className="inline-block text-xs font-extrabold uppercase tracking-widest text-pink-600 mb-2">★ {t('categoryGuidesKicker')}</span>
            <h2 className="text-3xl md:text-5xl font-extrabold text-gray-900 leading-tight">{t('categoryGuidesTitle')}</h2>
          </div>
          <p className="text-gray-500 text-lg max-w-md mt-3 md:mt-0">{t('categoryGuidesSub')}</p>
        </div>

        <div className="columns-1 sm:columns-2 lg:columns-3 gap-6 [column-fill:_balance]">
          {groups.map((g, gi) => {
            const th = THEME[g.group];
            return (
              <article key={g.group} className={`break-inside-avoid mb-6 rounded-3xl ${th.tint} shadow-sm ring-1 ring-black/5 overflow-hidden ${gi % 3 === 1 ? 'lg:mt-8' : ''}`}>
                {/* Lifestyle photo header (lib/home-images, Unsplash License — public/home/CREDITS.md).
                    Owner image rule (confirmed 2026-11-30): file NAME + ALT + TITLE + CAPTION (<figcaption>),
                    all naming the topic + The Winners, and the image LINKS to the theme's category page. */}
                <Link href={THEME_IMAGE[g.group].href} className="relative block h-36 overflow-hidden" title={`${t(`themes.${g.group}`)} · ${t('categoryGuidesTitle')} · ${SITE}`}>
                  <figure className="absolute inset-0 m-0">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={THEME_IMAGE[g.group].src} alt={`${t(`themes.${g.group}`)} · ${t('categoryGuidesTitle')} · ${SITE}`} title={`${t(`themes.${g.group}`)} · ${SITE}`} width={800} height={400} loading="lazy" className="absolute inset-0 w-full h-full object-cover" />
                    <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-black/65 via-black/15 to-transparent" />
                    <div aria-hidden="true" className={`absolute bottom-0 inset-x-0 h-1.5 bg-gradient-to-r ${th.band}`} />
                    <figcaption className="absolute bottom-0 inset-x-0 px-5 pb-3 flex items-center gap-3 text-white">
                      <span className="text-3xl drop-shadow" aria-hidden="true">{th.icon}</span>
                      <h3 className="text-xl font-extrabold drop-shadow">{t(`themes.${g.group}`)}</h3>
                    </figcaption>
                  </figure>
                </Link>
                <ul className="px-5 pt-4 pb-2 space-y-2">
                  {g.items.map((it) => (
                    <li key={it.slug}>
                      <Link href={`/best/${it.slug}`} className="group flex items-start gap-2 text-gray-800 hover:text-blue-700">
                        <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-gray-300 group-hover:bg-blue-500 shrink-0" aria-hidden="true" />
                        <span className="text-sm font-medium leading-snug">{anchor(it.name)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
                {/* Writer avatar: 96px copy (public/team/thumbs, ~3 KB; the About page keeps the originals).
                    Owner image rule: site-named file, alt + title name the writer + role + The Winners, linked. */}
                <Link href="/about" className="px-5 pb-4 pt-2 flex items-center gap-2 border-t border-black/5 hover:bg-white/60" title={`${WRITER_NAME[th.writer]} · ${ta(`team.${th.writer}.role`)} · ${SITE}`}>
                  <figure className="m-0 flex items-center gap-2">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/team/thumbs/thewinners-writer-${th.writer}.jpg`} alt={`${WRITER_NAME[th.writer]} · ${ta(`team.${th.writer}.role`)} · ${SITE}`} title={`${WRITER_NAME[th.writer]} · ${SITE}`} width={32} height={32} loading="lazy" className="w-8 h-8 rounded-full object-cover ring-2 ring-white shadow" />
                    <figcaption className="text-xs text-gray-500 leading-tight">
                      {t('pickedBy')} <span className="font-bold text-gray-700">{WRITER_NAME[th.writer]}</span>
                      <span className="block">{ta(`team.${th.writer}.role`)}</span>
                    </figcaption>
                  </figure>
                </Link>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
