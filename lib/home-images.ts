// ============================================
// home-images.ts — homepage lifestyle photos (HOME 2, 2026-11-30)
// ============================================
// Owner rules for EVERY image: a site-named SEO file name ("thewinners-…"), native alt + title text
// that names The Winners and the topic, and the image is a LINK to the related page.
// Files: public/home/*.jpg (free Unsplash photos, Unsplash License — public/home/CREDITS.md).
// ============================================

export const SITE = 'The Winners';

/** Theme photo + the category page the photo links to (first subcategory of the theme). */
export const THEME_IMAGE: Record<string, { src: string; href: string }> = {
  baby:       { src: '/home/thewinners-baby-buying-guides.jpg',       href: '/category/baby-kids' },
  sports:     { src: '/home/thewinners-sports-buying-guides.jpg',     href: '/category/fitness-sports' },
  garden:     { src: '/home/thewinners-garden-buying-guides.jpg',     href: '/category/garden-outdoor' },
  kitchen:    { src: '/home/thewinners-kitchen-buying-guides.jpg',    href: '/category/kitchen-appliances' },
  appliances: { src: '/home/thewinners-appliances-buying-guides.jpg', href: '/category/vacuum-cleaners' },
  tech:       { src: '/home/thewinners-tech-buying-guides.jpg',       href: '/category/phones-accessories' },
  tvaudio:    { src: '/home/thewinners-tvaudio-buying-guides.jpg',    href: '/category/headphones-earbuds' },
  beauty:     { src: '/home/thewinners-beauty-buying-guides.jpg',     href: '/category/skincare' },
  hobbies:    { src: '/home/thewinners-hobbies-buying-guides.jpg',    href: '/category/gaming' },
  home:       { src: '/home/thewinners-home-buying-guides.jpg',       href: '/category/furniture' },
};

// 800x450 JPEG q42 = 79 KB (Manager 6.10: the only above-the-fold image, <= 80 KB, fetchpriority high).
// JPEG, not WebP: middleware.ts's matcher passes .png/.jpg/.svg/.ico through but NOT .webp — a .webp
// path gets rewritten by next-intl and 404s (measured on the #160 preview). No .webp without fixing that.
export const VIDEO_COVER = '/home/thewinners-how-it-works.jpg';

/** Fallback photo for a blog card whose post has no main image yet: pick by topic words in the slug. */
export function blogFallbackImage(slug: string): string {
  const s = slug.toLowerCase();
  const rules: [RegExp, string][] = [
    [/laptop|phone|tablet|computer|monitor|printer|charger/, 'tech'],
    [/earbud|headphone|speaker|tv|television|soundbar|audio/, 'tvaudio'],
    [/air-fryer|coffee|kitchen|blender|toaster|kettle|cook/, 'kitchen'],
    [/vacuum|washing|dishwasher|iron|fan|air-condition|fridge|appliance/, 'appliances'],
    [/baby|kid|stroller|toy/, 'baby'],
    [/fitness|sport|run|treadmill|gym|bike/, 'sports'],
    [/garden|outdoor|camping|drill|tool|mower/, 'garden'],
    [/skin|beauty|hair|perfume|makeup|shav|tooth/, 'beauty'],
    [/gaming|camera|guitar|music|game/, 'hobbies'],
    [/sofa|furniture|bathroom|lighting|smart-home|home/, 'home'],
  ];
  for (const [re, theme] of rules) if (re.test(s)) return THEME_IMAGE[theme].src;
  return VIDEO_COVER; // general "how to compare / shop smart" posts
}
