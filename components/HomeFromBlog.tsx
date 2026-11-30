// ============================================
// HomeFromBlog.tsx — homepage "From Our Blog" card row.
// Server component → <a href="/blog/…"> links are in the raw SSR HTML (crawlable).
// Posts are a hand-picked static set (lib/home-featured HOME_TOP_POSTS); no DB.
// Rendered on the English home only (the blog is served in English today).
// ============================================

import { Link } from '@/i18n/navigation';
import type { BlogPick } from '@/lib/home-featured';
// HOME 2 2026-11-29 (owner): show the post's writer on the card. Same author file as the blog;
// photo when the author has one, else initials (like the blog pages). Static, 0 DB.
import authorsData from '@/content/blog/authors.json';
import fileMeta from '@/content/blog/posts.json';
import { supabase } from '@/lib/supabase';
import { blogFallbackImage, SITE } from '@/lib/home-images';

// HOME 2 2026-11-30 (owner): each card shows the post's MAIN image automatically: file post meta
// hero_image_url (if the blog lane adds it) → DB blog_posts.hero_image_url (published, en) → a matching
// lifestyle photo (lib/home-images). The DB read runs only when the ISR home regenerates (≤ once a
// day, EN home only, 1 small query); a read error just means fallback photos. 0 DB per visitor.
async function mainImages(slugs: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const meta = (Array.isArray(fileMeta) ? fileMeta : (fileMeta as { posts?: unknown[] }).posts || []) as { slug: string; hero_image_url?: string }[];
  for (const m of meta) if (slugs.includes(m.slug) && m.hero_image_url) out[m.slug] = m.hero_image_url;
  const missing = slugs.filter((s) => !out[s]);
  if (missing.length) {
    try {
      const { data } = await supabase.from('blog_posts').select('slug, hero_image_url').eq('status', 'published').eq('locale', 'en').in('slug', missing);
      for (const r of (data || []) as { slug: string; hero_image_url: string | null }[]) if (r.hero_image_url) out[r.slug] = r.hero_image_url;
    } catch { /* fallback photos */ }
  }
  return out;
}

interface Author { id: string; name: string; role?: string; avatar?: string }
const AUTHORS = new Map<string, Author>(
  ((authorsData as { authors: Author[] }).authors || []).map((a) => [a.id, a]),
);
// Only photos that exist under public/ (blog author files under /blog/authors are not in the repo).
const HAS_PHOTO = (src?: string) => !!src && src.startsWith('/team/');

function Byline({ authorId }: { authorId?: string }) {
  const a = authorId ? AUTHORS.get(authorId) : undefined;
  if (!a) return null;
  const initials = a.name.split(' ').map((n) => n[0]).join('').slice(0, 2);
  return (
    <span className="flex items-center gap-2 mb-3">
      {HAS_PHOTO(a.avatar) ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={a.avatar} alt="" width={32} height={32} loading="lazy" className="w-8 h-8 rounded-full object-cover" />
      ) : (
        <span aria-hidden="true" className="w-8 h-8 rounded-full bg-gradient-to-br from-blue-500 to-indigo-600 text-white text-xs font-bold flex items-center justify-center">
          {initials}
        </span>
      )}
      <span className="text-sm leading-tight">
        <span className="block font-semibold text-gray-700">{a.name}</span>
        {a.role && <span className="block text-xs text-gray-400">{a.role}</span>}
      </span>
    </span>
  );
}

interface Props {
  title: string;
  sub: string;
  cta: string;
  posts: BlogPick[];
}

export default async function HomeFromBlog({ title, sub, cta, posts }: Props) {
  if (!posts || posts.length === 0) return null;
  const images = await mainImages(posts.map((p) => p.slug));

  return (
    <section className="py-16 bg-gray-50">
      <div className="max-w-6xl mx-auto px-4">
        <div className="text-center mb-10">
          <h2 className="text-3xl md:text-4xl font-bold text-gray-800 mb-4">{title}</h2>
          <p className="text-gray-500 text-lg">{sub}</p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {posts.map((p) => (
            <Link
              key={p.slug}
              href={`/blog/${p.slug}`}
              className="block bg-white rounded-2xl shadow-md hover:shadow-xl transition-shadow overflow-hidden group"
            >
              {/* Owner image rule (confirmed 2026-11-30): file NAME + ALT + TITLE + CAPTION (<figcaption> = the
                  card text with the post title) + link (the whole card links to the post). */}
              <figure className="m-0">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={images[p.slug] || blogFallbackImage(p.slug)} alt={`${p.title} · ${SITE}`} title={`${p.title} · ${SITE}`} width={800} height={400} loading="lazy" className="w-full h-40 object-cover group-hover:scale-105 transition-transform duration-500" />
              <figcaption className="p-6">
              <Byline authorId={p.authorId} />
              <h3 className="font-bold text-lg text-gray-800 mb-3 leading-snug group-hover:text-blue-600 transition-colors">
                {p.title}
              </h3>
              <span className="inline-flex items-center text-blue-600 font-medium text-sm">
                {cta}
                <svg className="w-4 h-4 ms-1 rtl:rotate-180" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                </svg>
              </span>
              </figcaption>
              </figure>
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}
