import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ExitPool, exitProxy, newSessionId, probeProxy, type Exit, type PoolOptions } from "google-serp-api";
import { parseHTML } from "linkedom";
import { classifyMapsPage, isLimitedView, NO_RESULTS, parseHours, parsePlace, parseResults, parseReviews } from "./parse.js";
import type { Place, PlaceDetails, SearchResult } from "./types.js";

export interface SearchOptions {
  /** Two-letter country the residential exit IP is in. Default "us". */
  country?: string;
  /** Most places to return. Default 20; Maps lists up to ~120 for a query. */
  limit?: number;
  /**
   * Open each place for phone, website, hours, rating breakdown, review topics and reviews.
   * About 2–4 s and 50–250 KB of traffic per place. Default false.
   */
  details?: boolean;
  /** Overall time budget. Default 60 s, plus 15 s per place when `details` is on. */
  timeoutMs?: number;
  /** Browsers (exit IPs) to try before giving up. Default 6 with a proxy, 1 without. */
  maxExits?: number;
  /** Browser pool to reuse between calls; by default one shared pool, closed by `closeBrowsers()`. */
  pool?: ExitPool;
  /** Progress lines, e.g. `console.error`. */
  log?: (message: string) => void;
}

const FEED = 'div[role="feed"]';
const CARD_LINK = `${FEED} div[role="article"] a.hfpxzc`;
const PLACE_H1 = "h1.DUwDvf";
// Map tiles, the street-view legend bundle and telemetry: the scraper reads the list and the
// panel, so these are traffic for nothing. Images, media and fonts are already blocked by the pool.
const BLOCK = /\/maps\/vt\b|\/kh\/v|streetviewpixels|CompactLegend|\/gen_204|\/log\?|\/maps\/preview\/log/;

let shared: ExitPool | undefined;

/** The pool searches use when none is given. */
export function defaultPool(opts?: PoolOptions): ExitPool {
  shared ??= new ExitPool(opts);
  return shared;
}

/** Close the browsers of the shared pool, so the process can exit. */
export async function closeBrowsers(): Promise<void> {
  const p = shared;
  shared = undefined;
  await p?.close();
}

export function mapsSearchUrl(query: string): string {
  return `https://www.google.com/maps/search/${encodeURIComponent(query.trim()).replace(/%20/g, "+")}?hl=en`;
}

const prepared = new WeakSet<Exit>();
async function prepare(exit: Exit): Promise<void> {
  if (prepared.has(exit)) return;
  prepared.add(exit);
  await exit.page.route(BLOCK, (route) => route.abort());
}

const OPEN_HOURS = '[data-item-id="oh"]';
const HOURS_TABLE = "table.eK4R0e";
const HOURS_PANE = 'div[role="main"]:has(h1:text-is("Hours"))';

/** GMS_DEBUG=<dir>: save each page read, to turn into a test fixture when a field goes missing. */
function dump(name: string, html: string): void {
  const dir = process.env.GMS_DEBUG;
  if (!dir || dir === "1") return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.html`), html);
}

/** GMS_DEBUG: log how long each step of reading a place takes. */
function timer(log: (m: string) => void): (step: string) => void {
  let t = Date.now();
  return (step) => {
    if (process.env.GMS_DEBUG) log(`  ${step} ${Date.now() - t}ms`);
    t = Date.now();
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Search Google Maps and return the places it lists, optionally with each place's details. */
export async function searchPlaces(query: string, opts: SearchOptions = {}): Promise<SearchResult> {
  const started = Date.now();
  const country = (opts.country ?? "us").toLowerCase();
  const limit = Math.max(1, Math.min(opts.limit ?? 20, 200));
  const deadline = started + (opts.timeoutMs ?? 60_000 + (opts.details ? limit * 15_000 : 0));
  const pool = opts.pool ?? defaultPool();
  const log = opts.log ?? (() => {});
  const maps_url = mapsSearchUrl(query);
  const base = { query, country, maps_url, places: [], end_of_list: false, limited_view: false };
  const finish = (r: Partial<SearchResult> & Pick<SearchResult, "status" | "exits">): SearchResult => ({
    ...base,
    ...r,
    elapsed_ms: Date.now() - started,
  });

  if (!query.trim()) return finish({ status: "error", exits: 0, error: "Empty query." });

  let source;
  try {
    source = await pool.proxySource();
  } catch (err) {
    return finish({ status: "error", exits: 0, error: err instanceof Error ? err.message : String(err) });
  }
  const maxExits = opts.maxExits ?? (source ? 6 : 1);

  let exits = 0;
  let refused = 0;
  let probed = false;
  let lastError = "";
  while (exits < maxExits && Date.now() < deadline) {
    exits++;
    let exit: Exit | undefined;
    let served = false;
    try {
      exit = await pool.acquire(country, deadline);
      await prepare(exit);
      const url = await exit.open(maps_url, {
        waitFor: `${FEED}, ${PLACE_H1}, ${NO_RESULTS}`,
        timeoutMs: Math.min(45_000, Math.max(5_000, deadline - Date.now())),
      });
      await exit.page.waitForSelector(`${CARD_LINK}, ${PLACE_H1}, ${NO_RESULTS}`, { timeout: within(deadline, 10_000) }).catch(() => {});
      const html = await exit.page.content();
      const kind = classifyMapsPage(url, html);
      if (kind === "empty") {
        log(`exit ${exits}: served, Maps found nothing`);
        return finish({ status: "empty", exits, places: [], end_of_list: true, limited_view: isLimitedView(html) });
      }
      if (kind !== "results" && kind !== "place") {
        refused++;
        lastError = kind === "sorry" ? "Google refused this IP (/sorry captcha)." : `Unexpected page: ${url}`;
        log(`exit ${exits}: refused (${kind}), trying a fresh IP`);
        continue;
      }
      served = true;
      log(`exit ${exits}: served`);
      if (kind === "place") {
        // A query that names one place (an address, a landmark) opens that place directly. Maps
        // swaps the search URL for the place URL, which carries the IDs, a few seconds later.
        await exit.page.waitForURL(/\/maps\/place\//, { timeout: within(deadline, 6_000) }).catch(() => {});
        const details = await readPlace(exit, opts.details ?? false, deadline, log);
        if (!details) return finish({ status: "empty", exits, limited_view: isLimitedView(html) });
        const { reviews: _r, ...summary } = details;
        const place = { position: 1, sponsored: false, ...summary, url: details.url || url, ...(opts.details ? { details } : {}) };
        return finish({ status: "ok", exits, places: [place], end_of_list: true, limited_view: isLimitedView(html) });
      }
      const list = await scrollFeed(exit, limit, deadline - (opts.details ? 10_000 : 0), log);
      if (list.places.length === 0 && !list.end_of_list) {
        // The list came up but no card ever rendered: a broken load, not a search with no results.
        lastError = "the results list stayed empty";
        log(`exit ${exits}: ${lastError}, trying a fresh IP`);
        continue;
      }
      const places: (Place & { details?: PlaceDetails })[] = list.places.slice(0, limit);
      if (opts.details) await addDetails(exit, places, deadline, log);
      return finish({
        status: places.length ? "ok" : "empty",
        exits,
        places,
        end_of_list: list.end_of_list,
        limited_view: list.limited_view,
      });
    } catch (err) {
      lastError = err instanceof Error ? err.message.split("\n")[0]! : String(err);
      log(`exit ${exits}: ${lastError}`);
      if (/No display|Xvfb|Executable doesn't exist|browserType\.launch/i.test(lastError)) break;
      if (/ERR_TUNNEL_CONNECTION_FAILED|ERR_INVALID_AUTH_CREDENTIALS|ERR_PROXY_AUTH|\b40[27]\b/.test(lastError)) {
        pool.forgetProxySource();
        // Chrome hides why the gateway refused the tunnel. Out of traffic or a wrong password does
        // not change with the next IP: ask the gateway once and stop if that is the reason.
        const left = deadline - Date.now();
        const fresh = source && !probed && left > 1_000 ? await pool.proxySource().catch(() => null) : null;
        if (fresh) {
          probed = true;
          const code = await probeProxy(exitProxy(fresh, country, newSessionId(), pool.opts.env)!, Math.min(8_000, left));
          if (code === 402 || code === 407) {
            lastError =
              code === 402
                ? "The proxy answered 402: this sub-user has no traffic left. Add traffic in the ProxyHat dashboard or use another sub-user (PROXYHAT_SUBUSER)."
                : "The proxy answered 407: the proxy username or password is wrong.";
            break;
          }
        }
      }
    } finally {
      if (exit) await pool.release(exit, served);
    }
  }
  const hint = /Executable doesn't exist/i.test(lastError)
    ? " No Chrome found: install Google Chrome, or run `npx patchright install chrome`."
    : source
      ? ""
      : " No proxy is configured, so every try comes from this machine's IP; set PROXYHAT_USERNAME/PROXYHAT_PASSWORD or PROXY_URL.";
  return finish({
    status: refused > 0 && refused === exits ? "blocked" : "error",
    exits,
    error: `${lastError || "Timed out."}${hint}`,
  });
}

/** Scroll the results list until it holds `limit` places, ends, or stops growing. */
async function scrollFeed(exit: Exit, limit: number, deadline: number, log: (m: string) => void) {
  const page = exit.page;
  let parsed = parseResults(await page.content());
  let stalls = 0;
  while (parsed.places.length < limit && !parsed.end_of_list && stalls < 2 && Date.now() < deadline - 3_000) {
    const before = await page.locator(CARD_LINK).count();
    await page.evaluate((sel) => document.querySelector(sel)?.scrollBy(0, 10_000), FEED);
    const grew = await page
      .waitForFunction(
        ([sel, n]) => document.querySelectorAll(sel as string).length > (n as number) || /reached the end of the list/i.test(document.body.innerText),
        [CARD_LINK, before] as const,
        { timeout: 5_000 },
      )
      .then(() => true)
      .catch(() => false);
    stalls = grew ? 0 : stalls + 1;
    parsed = parseResults(await page.content());
    log(`list: ${parsed.places.length} places${parsed.end_of_list ? " (end)" : ""}`);
  }
  return parsed;
}

/** Open each place from the list in turn (click, read, back) and attach its details. */
async function addDetails(exit: Exit, places: (Place & { details?: PlaceDetails })[], deadline: number, log: (m: string) => void) {
  const page = exit.page;
  for (const place of places) {
    if (Date.now() > deadline - 5_000) {
      log("details: out of time, the rest are without details");
      break;
    }
    const t0 = Date.now();
    try {
      // Positions skip the places Maps repeats, so find the card by its ID (or name) rather than by position.
      const found = await page
        .locator(CARD_LINK)
        .evaluateAll(
          (links, [id, name]) => {
            const norm = (s: string | null) => (s ?? "").replace(/\s+/g, " ").trim();
            const decode = (s: string) => {
              try {
                return decodeURIComponent(s);
              } catch {
                return s;
              }
            };
            if (id) return links.findIndex((a) => decode(a.getAttribute("href") ?? "").includes(id));
            return links.findIndex((a) => norm(a.getAttribute("aria-label")) === name);
          },
          [place.data_id ?? "", place.name] as const,
        );
      if (found < 0) throw new Error("the card is no longer in the list");
      await openCard(exit, found, place.name, place.data_id, deadline);
      const details = await readPlace(exit, true, deadline, log);
      if (details) {
        // The list link carries the place ID, which the panel URL does not always have.
        place.details = { ...details, ...pickIds(place), url: place.url };
      }
      log(`details ${place.position}: ${place.name} — ${details?.reviews.length ?? 0} reviews, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    } catch (err) {
      log(`details ${place.position}: ${err instanceof Error ? err.message.split("\n").slice(0, process.env.GMS_DEBUG ? 12 : 1).join("\n") : err}`);
      const dir = process.env.GMS_DEBUG;
      if (dir && dir !== "1") {
        dump(`fail-${place.position}`, await page.content().catch(() => ""));
        await page.screenshot({ path: join(dir, `fail-${place.position}.png`) }).catch(() => {});
        log(`  url ${page.url()} · pages ${page.context().pages().length}`);
      }
    }
    await backToList(exit, deadline);
  }
}

/** A wait of at most `ms`, cut to the time left before `deadline` (never 0: that means "no limit"). */
function within(deadline: number, ms: number): number {
  return Math.max(1, Math.min(ms, deadline - Date.now()));
}

/**
 * Click the n-th card and wait for its panel. Right after the list loads, Maps lays a loading veil
 * over it and a click can be lost while the app is still starting, so wait for the card to be the
 * topmost element, and click once more if the panel does not come.
 */
async function openCard(exit: Exit, index: number, name: string, dataId: string | undefined, deadline: number): Promise<void> {
  const page = exit.page;
  const link = page.locator(CARD_LINK).nth(index);
  await link.scrollIntoViewIfNeeded({ timeout: within(deadline, 5_000) });
  // Chains put same-named places next to each other, so the heading alone could still be the
  // previous panel's: when the card has an ID, also wait for the panel URL to carry it.
  const opened = (timeout: number) =>
    page
      .waitForFunction(
        ([sel, n, id]) => {
          const h = (document.querySelector(sel as string)?.textContent ?? "").replace(/\s+/g, " ").trim();
          let href = location.href;
          try {
            href = decodeURIComponent(href);
          } catch {}
          return h === n && (!id || href.includes(id as string));
        },
        [PLACE_H1, name, dataId ?? ""] as const,
        { timeout: within(deadline, timeout) },
      )
      .then(() => true, () => false);
  for (let attempt = 0; attempt < 3; attempt++) {
    await page
      .waitForFunction(
        ([sel, i]) => {
          const a = document.querySelectorAll(sel as string)[i as number];
          if (!a) return false;
          const r = a.getBoundingClientRect();
          const top = document.elementFromPoint(r.x + r.width / 2, r.y + Math.min(r.height / 2, 20));
          return !!top && a.contains(top);
        },
        [CARD_LINK, index] as const,
        { timeout: within(deadline, 6_000) },
      )
      .catch(() => {});
    // A trusted click when nothing covers the card; otherwise the anchor's own click().
    await link.click({ timeout: 3_000 }).catch(() => link.evaluate((a) => (a as HTMLElement).click()));
    if (await opened(attempt === 2 ? 12_000 : 6_000)) return;
    if (Date.now() >= deadline) break;
  }
  throw new Error(`the panel for "${name}" did not open`);
}

function pickIds(p: Place) {
  const out: Partial<Place> = {};
  for (const k of ["place_id", "data_id", "cid", "latitude", "longitude"] as const) if (p[k] !== undefined) (out as Record<string, unknown>)[k] = p[k];
  return out;
}

/** Read the open place panel; with `reviews`, also open its Reviews tab for the full set. */
async function readPlace(exit: Exit, reviews: boolean, deadline: number, log: (m: string) => void): Promise<PlaceDetails | null> {
  const page = exit.page;
  // Contact rows and the rating breakdown render a moment after the heading.
  const mark = timer(log);
  await page.waitForSelector('[data-item-id="address"], [data-item-id^="phone"]', { timeout: within(deadline, 5_000) }).catch(() => {});
  await page.waitForSelector("tr.BHOKXe", { timeout: within(deadline, 1_500) }).catch(() => {});
  mark("panel");
  const html = await page.content();
  dump(`place-${Date.now()}`, html);
  const place = parsePlace(html, page.url());
  if (place && !place.hours && Date.now() < deadline - 3_000 && (await page.locator(OPEN_HOURS).count())) {
    // Some places show only "Open · Closes 9 PM"; that row opens an "Hours" pane with the week.
    try {
      await page.locator(OPEN_HOURS).first().click({ timeout: 3_000 });
      await page.waitForSelector(`${HOURS_PANE} ${HOURS_TABLE}`, { timeout: 4_000 });
      const pane = await page.locator(HOURS_PANE).last().innerHTML();
      dump(`hours-${Date.now()}`, pane);
      const hours = parseHours(`<div>${pane}</div>`);
      if (hours.length) place.hours = hours;
    } catch (err) {
      log(`hours: ${err instanceof Error ? err.message.split("\n")[0] : err}`);
    }
    if (!(await page.locator(PLACE_H1).first().isVisible().catch(() => false))) {
      await page.locator('button[aria-label="Back"]').first().click({ timeout: 3_000 }).catch(() => {});
      await page.waitForSelector(PLACE_H1, { state: "visible", timeout: 5_000 }).catch(() => {});
    }
  }
  mark("hours");
  if (!place || !reviews || Date.now() > deadline - 3_000) return place;
  const tab = page.locator('button[role="tab"][aria-label^="Reviews"]').first();
  if ((await tab.count()) === 0) return place;
  try {
    await tab.click({ timeout: 5_000 });
    // The overview already holds its first 3 reviews: wait until the tab shows more than that.
    const want = Math.min(5, place.reviews_count ?? 5);
    await page
      .waitForFunction(
        ([n, seen]) => {
          const ids = new Set([...document.querySelectorAll("div.jftiEf[data-review-id]")].map((e) => e.getAttribute("data-review-id")));
          return ids.size >= (n as number) || (ids.size > (seen as number) && ids.size > 0);
        },
        [want, place.reviews.length] as const,
        { timeout: within(deadline, 6_000) },
      )
      .catch(() => {});
    mark("reviews tab");
    // Expand clipped review texts in one go; Playwright clicks one by one cost seconds per place.
    const clipped = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll<HTMLElement>("div.jftiEf button.w8nwRe")];
      for (const b of buttons) b.click();
      return buttons.length;
    });
    if (clipped)
      await page
        .waitForFunction(() => document.querySelectorAll("div.jftiEf button.w8nwRe").length === 0, undefined, { timeout: 1_500 })
        .catch(() => {});
    mark("see more");
    const { document } = parseHTML(await page.content());
    const full = parseReviews(document as unknown as Document);
    if (full.length >= place.reviews.length) place.reviews = full;
  } catch (err) {
    log(`reviews tab: ${err instanceof Error ? err.message.split("\n")[0] : err}`);
  }
  return place;
}

/** Close the place panel and wait for the results list to come back. */
async function backToList(exit: Exit, deadline: number): Promise<void> {
  const page = exit.page;
  for (let i = 0; i < 3 && Date.now() < deadline; i++) {
    if (await page.locator(CARD_LINK).first().isVisible().catch(() => false)) return;
    const back = page.locator('button[aria-label="Back"]').first();
    if (await back.count()) await back.click({ timeout: 3_000 }).catch(() => {});
    else await page.goBack({ timeout: 10_000 }).catch(() => {});
    await page.waitForSelector(CARD_LINK, { state: "visible", timeout: within(deadline, 5_000) }).catch(() => {});
    await sleep(200);
  }
}
