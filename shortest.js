// Finds a short link route between two Wikipedia articles with the MediaWiki API.
// Checks 1, 2 and 3 clicks. 1-2 clicks are exact; the 3-click search only looks at a
// sample of the pages that link to the target, so "none found" means "probably 4+".
// ponytail: sampled 3-click search; a real link-graph dump (e.g. sdow) would make it exact.

const API = 'https://en.wikipedia.org/w/api.php';
const UA = { 'User-Agent': 'WikiraceDiscordActivity/0.1 (https://github.com/Ashishyg/Wiki-Race)' };
const BACKLINK_SAMPLE = 1500; // pages linking to the target we try for 3-click routes
const MAX_REQUESTS = 90;

async function* query(params, budget) {
  let cont = {};
  do {
    if (budget.left-- <= 0) throw new Error('budget');
    const url = API + '?' + new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', ...params, ...cont });
    const r = await fetch(url, { headers: UA });
    if (!r.ok) throw new Error('Wikipedia ' + r.status);
    const data = await r.json();
    yield data.query ?? {};
    cont = data.continue ?? null;
  } while (cont);
}

const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

// pages of `title`'s links (redirects resolved, red links dropped) that link to any of `goals`
async function linkersAmongLinks(title, goals, budget) {
  const hits = new Map(); // page -> goal it links to
  for (const goalChunk of chunks(goals, 50)) {
    for await (const q of query({
      generator: 'links', titles: title, gplnamespace: '0', gpllimit: 'max', redirects: '1',
      prop: 'links', pltitles: goalChunk.join('|'), pllimit: 'max',
    }, budget)) {
      for (const p of q.pages ?? []) if (!p.missing && p.links?.length && !hits.has(p.title)) hits.set(p.title, p.links[0].title);
    }
    if (hits.size) break;
  }
  return hits;
}

export async function shortestRoute(start, target) {
  const budget = { left: MAX_REQUESTS };
  // titles that land on the target: itself plus its redirects ("UK" -> "United Kingdom")
  const aliases = [target];
  for await (const q of query({ titles: target, prop: 'redirects', rdnamespace: '0', rdlimit: 'max' }, budget)) {
    for (const r of q.pages?.[0]?.redirects ?? []) aliases.push(r.title);
  }

  // 1 click: does start link to the target (or a redirect to it)?
  for await (const q of query({ titles: start, prop: 'links', pltitles: aliases.slice(0, 50).join('|'), pllimit: 'max' }, budget)) {
    if (q.pages?.[0]?.links?.length) return { path: [start, target], clicks: 1, exact: true };
  }

  // 2 clicks: a page linked from start that links to the target
  const two = await linkersAmongLinks(start, aliases.slice(0, 50), budget);
  if (two.size) return { path: [start, [...two.keys()][0], target], clicks: 2, exact: true };

  // 3 clicks: start -> a -> b -> target, b drawn from pages that link to the target
  const backlinks = new Set();
  try {
    for await (const q of query({ list: 'backlinks', bltitle: target, blnamespace: '0', bllimit: 'max', blredirect: '1' }, budget)) {
      for (const b of q.backlinks ?? []) {
        if (b.redirect) b.redirlinks?.forEach((x) => x.ns === 0 && backlinks.add(x.title));
        else backlinks.add(b.title);
      }
      if (backlinks.size >= BACKLINK_SAMPLE) break;
    }
  } catch (e) {
    if (e.message !== 'budget') throw e;
  }
  backlinks.delete(start);
  try {
    const three = await linkersAmongLinks(start, [...backlinks].slice(0, BACKLINK_SAMPLE), budget);
    if (three.size) {
      const [a, b] = three.entries().next().value;
      return { path: [start, a, b, target], clicks: 3, exact: false };
    }
  } catch (e) {
    if (e.message !== 'budget') throw e;
  }
  return null; // probably 4+ clicks
}

// self-check: node shortest.js "Start" "Target"
if (import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  const [a = 'Euagridae', b = 'Spider'] = process.argv.slice(2);
  console.time('search');
  const r = await shortestRoute(a, b);
  console.timeEnd('search');
  console.log(r ?? 'no route in 3 clicks');
}
