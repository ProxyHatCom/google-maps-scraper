import { parseHTML } from "linkedom";
import type { OpeningHours, PageKind, Place, PlaceDetails, Review, ReviewTopic } from "./types.js";

/*
 * Parsers for the Google Maps web app (requested with hl=en). They read the rendered DOM, which
 * the scraper saves after the page settles; the class names are Google's and change now and then,
 * so every field is optional and the tests pin them to saved pages in test/fixtures.
 */

const LIMITED_VIEW = /seeing a limited view of Google Maps/i;
const END_OF_LIST = /reached the end of the list/i;
/** "Google Maps can't find <query>": the search ran and found nothing. */
export const NO_RESULTS = 'div[role="main"] .Q2vNVc';
const NO_RESULTS_TEXT = /Google Maps can(?:'|\u2019)t find/i;
const STATUS = /^(Open|Closed|Opens|Closes|Temporarily closed|Permanently closed|Hours or services may differ)\b/i;
const SERVICES = /\b(Dine-in|Takeout|Take-out|Delivery|No-contact delivery|Curbside pickup|In-store (shopping|pickup)|Drive-through|Onsite services|Online appointments)\b/i;
const PRICE = /^(\${1,4}|€{1,4}|£{1,4}|¥{1,4}|₹{1,4}|[$€£¥₹]\s?\d[\d,.]*\s?[–-]\s?[$€£¥₹]?\d[\d,.]*\+?|[$€£¥₹]\d[\d,.]*\+)$/;
const PHONE = /^\+?[\d\s().-]{7,}$/;

function doc(html: string): Document {
  return parseHTML(html).document as unknown as Document;
}

/** Text with any whitespace (Google puts U+202F before AM/PM) collapsed to single spaces. */
function norm(s: string | null | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim();
}

function text(el: Element | null | undefined): string {
  return norm(el?.textContent);
}

function attr(el: Element | null | undefined, name: string): string {
  return norm(el?.getAttribute(name));
}

/** "2,028" → 2028, "4.5" → 4.5; undefined when there is no number. */
export function num(s: string | null | undefined): number | undefined {
  const m = (s ?? "").match(/\d[\d,]*(\.\d+)?/);
  return m ? Number(m[0].replace(/,/g, "")) : undefined;
}

/** What kind of page this is. */
export function classifyMapsPage(url: string, html: string, d: Document = doc(html)): PageKind {
  if (/\/sorry\//.test(url) || /id="captcha-form"/.test(html)) return "sorry";
  if (/consent\.google\./.test(url)) return "consent";
  if (d.querySelector('div[role="feed"]')) return "results";
  if (d.querySelector("h1.DUwDvf")) return "place";
  const main = d.querySelector('div[role="main"]');
  if (d.querySelector(NO_RESULTS) || (main && NO_RESULTS_TEXT.test(main.textContent ?? ""))) return "empty";
  if (/unusual traffic from your computer network/i.test(html)) return "sorry";
  return "unknown";
}

export function isLimitedView(html: string): boolean {
  return LIMITED_VIEW.test(html);
}

/**
 * IDs and coordinates a Maps place URL carries in its `data=` blob:
 * `!1s<data_id>` `!3d<lat>` `!4d<lng>` `!19s<place_id>`.
 */
export function idsFromUrl(url: string): Pick<Place, "data_id" | "cid" | "place_id" | "latitude" | "longitude"> {
  let u = url;
  try {
    u = decodeURIComponent(url);
  } catch {
    // keep the raw URL
  }
  const out: Pick<Place, "data_id" | "cid" | "place_id" | "latitude" | "longitude"> = {};
  const id = u.match(/!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i)?.[1];
  if (id) {
    out.data_id = id;
    out.cid = BigInt(id.split(":")[1]!).toString();
  }
  const lat = u.match(/!3d(-?\d+(?:\.\d+)?)/)?.[1];
  const lng = u.match(/!4d(-?\d+(?:\.\d+)?)/)?.[1];
  if (lat && lng) {
    out.latitude = Number(lat);
    out.longitude = Number(lng);
  }
  const pid = u.match(/!19s(ChIJ[\w-]+)/)?.[1];
  if (pid) out.place_id = pid;
  return out;
}

/** A place link without Google's tracking parameters (authuser, g_ep, rclk, entry …). */
export function cleanPlaceUrl(href: string): string {
  if (!href) return "";
  try {
    const u = new URL(href, "https://www.google.com");
    const hl = u.searchParams.get("hl");
    u.search = hl ? `?hl=${hl}` : "";
    return u.toString();
  } catch {
    return href;
  }
}

/** The segments of a card line ("Coffee shop · ♿ · 1300 S Congress Ave"), icons dropped. */
function segments(row: Element): string[] {
  const parts = [...row.children].length ? [...row.children].map((c) => text(c)) : [text(row)];
  return parts
    .flatMap((p) => p.split("·"))
    .map((p) => p.trim())
    // Icons (wheelchair access and the like) are Private Use Area glyphs of an icon font.
    .filter((p) => p.replace(/[\p{Co}\s]/gu, "").length > 0);
}

/** Places in the results list (`div[role=feed]`), in order. */
export function parseResults(html: string): { places: Place[]; end_of_list: boolean; limited_view: boolean } {
  const d = doc(html);
  const places: Place[] = [];
  // Maps repeats some places further down a long list; an ad and the organic listing of the same
  // place are both kept.
  const seen = new Set<string>();
  for (const card of d.querySelectorAll('div[role="feed"] div[role="article"]')) {
    const link = card.querySelector("a.hfpxzc");
    const href = link?.getAttribute("href");
    const name = attr(link, "aria-label") || text(card.querySelector(".qBF1Pd"));
    if (!href || !name) continue;
    const sponsored = !!card.querySelector('[aria-label^="Sponsored"], .jHLihd');
    const ids = idsFromUrl(href);
    const key = `${sponsored ? "ad " : ""}${ids.data_id ?? cleanPlaceUrl(href)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const place: Place = {
      position: places.length + 1,
      name,
      ...ids,
      url: cleanPlaceUrl(href),
      sponsored,
    };
    const stars = card.querySelector('span[role="img"][aria-label*="star"]');
    if (stars) {
      place.rating = num(text(stars.querySelector(".MW4etd")) || attr(stars, "aria-label"));
      place.reviews_count = num(text(stars.querySelector(".UY7F9")) || attr(stars, "aria-label").split("stars")[1]);
    }
    // Lines under the rating: "category · price · address", then description, status, services.
    const rows = [...card.querySelectorAll(".W4Efsd .W4Efsd")].filter((r) => !r.querySelector(".W4Efsd"));
    rows.forEach((row, i) => {
      const segs = segments(row);
      if (!segs.length) return;
      if (i === 0) {
        place.category = segs[0];
        const rest = segs.slice(1);
        const price = rest.find((s) => PRICE.test(s));
        if (price) place.price = price;
        const addr = rest.filter((s) => s !== price);
        if (addr.length) place.address = addr[addr.length - 1];
        return;
      }
      if (STATUS.test(segs[0]!)) {
        const phone = segs.find((s) => PHONE.test(s));
        if (phone) place.phone = phone;
        place.open_state = segs.filter((s) => s !== phone).join(" · ");
        return;
      }
      if (segs.every((s) => SERVICES.test(s))) {
        place.service_options = segs;
        return;
      }
      if (segs.length === 1 && PHONE.test(segs[0]!)) {
        place.phone = segs[0];
        return;
      }
      if (!place.description) place.description = segs.join(" · ");
    });
    places.push(place);
  }
  return { places, end_of_list: END_OF_LIST.test(html), limited_view: isLimitedView(html) };
}

/** Unwrap Google's `/url?q=` redirect, if any. */
function unwrap(href: string): string {
  try {
    const u = new URL(href, "https://www.google.com");
    if (u.pathname === "/url") return u.searchParams.get("q") ?? u.searchParams.get("url") ?? href;
    return u.toString();
  } catch {
    return href;
  }
}

function afterColon(label: string | null | undefined): string | undefined {
  const v = (label ?? "").replace(/^[^:]+:\s*/, "").trim();
  return v || undefined;
}

/** Reviews shown in the panel (overview shows ~3, the Reviews tab up to 5 when signed out). */
export function parseReviews(root: Document | Element): Review[] {
  const out: Review[] = [];
  const seen = new Set<string>();
  for (const r of root.querySelectorAll("div.jftiEf[data-review-id]")) {
    const id = r.getAttribute("data-review-id")!;
    if (seen.has(id)) continue;
    seen.add(id);
    const author = attr(r, "aria-label") || text(r.querySelector(".d4r55"));
    const review: Review = { review_id: id, author, photos: r.querySelectorAll("button.Tya61d").length };
    const href = r.querySelector("button.al6Kxe, button.WEBjve")?.getAttribute("data-href");
    if (href) review.author_url = href.replace(/\?.*$/, "");
    const info = text(r.querySelector(".RfnDt"));
    if (info) review.author_info = info;
    const stars = attr(r.querySelector("span.kvMYJc"), "aria-label") || text(r.querySelector(".fzvQIb"));
    const rating = num(stars);
    if (rating !== undefined) review.rating = rating;
    const date = text(r.querySelector(".rsqaWe, .xRkPPb"));
    if (date) review.date = date.replace(/\s*on\s+\w+$/, "");
    const body = text(r.querySelector(".MyEned .wiI7pd"));
    if (body) review.text = body;
    const reply = r.querySelector(".CDe7pd");
    if (reply) {
      const t = text(reply.querySelector(".wiI7pd"));
      if (t) review.owner_response = { text: t, ...(text(reply.querySelector(".DZSIDd")) ? { date: text(reply.querySelector(".DZSIDd")) } : {}) };
    }
    out.push(review);
  }
  return out;
}

/**
 * Opening hours from the week table: in the place panel, or in the "Hours" pane that the
 * "Open · Closes 9 PM" row opens when the panel shows no table.
 */
export function parseHours(root: Document | Element | string): OpeningHours[] {
  const main = typeof root === "string" ? doc(root) : root;
  const hours: OpeningHours[] = [];
  for (const tr of main.querySelectorAll("table.eK4R0e tr")) {
    // A holiday row reads <div>Thursday</div><div class="GfF3rf">(Christmas Eve)</div> and its
    // hours cell adds "Hours might differ"; those go to `note`, so `day` stays a plain weekday.
    const dayCell = tr.querySelector("td.ylH6lf");
    const day = text(dayCell?.querySelector("div:not(.GfF3rf)")) || text(dayCell);
    const cell = tr.querySelector("td.mxowUb");
    const lis = cell ? [...cell.querySelectorAll("li")].map((li) => text(li)).filter(Boolean) : [];
    const h = lis.length ? lis.join(", ") : text(cell);
    const notes = [...(dayCell?.querySelectorAll(".GfF3rf") ?? []), ...(cell?.querySelectorAll(".GfF3rf") ?? [])]
      .map((n) => text(n).replace(/^\((.*)\)$/, "$1"))
      .filter(Boolean);
    if (day && h && !hours.some((x) => x.day === day)) hours.push(notes.length ? { day, hours: h, note: notes.join(" · ") } : { day, hours: h });
  }
  return hours;
}

/** The open place panel: contact details, hours, rating breakdown, review topics and reviews. */
export function parsePlace(html: string, pageUrl = ""): PlaceDetails | null {
  const d = doc(html);
  const name = text(d.querySelector("h1.DUwDvf"));
  if (!name) return null;
  const main = d.querySelector(`div[role="main"][aria-label="${CSS_escape(name)}"]`) ?? d;
  const place: PlaceDetails = { name, ...idsFromUrl(pageUrl), url: cleanPlaceUrl(pageUrl), reviews: [] };

  const header = main.querySelector(".F7nice");
  if (header) {
    const rating = num(text(header.querySelector('span[aria-hidden="true"]')));
    if (rating !== undefined) place.rating = rating;
    const count = num(attr(header.querySelector('span[aria-label$="reviews"], span[aria-label$="review"]'), "aria-label"));
    if (count !== undefined) place.reviews_count = count;
  }
  const category = text(main.querySelector("button.DkEaL"));
  if (category) place.category = category;

  const item = (id: string) => main.querySelector(`[data-item-id="${id}"]`);
  const address = afterColon(attr(item("address"), "aria-label"));
  if (address) place.address = address;
  const site = main.querySelector('a[data-item-id="authority"]')?.getAttribute("href");
  if (site) place.website = unwrap(site);
  const phoneEl = main.querySelector('[data-item-id^="phone:tel:"]');
  if (phoneEl) {
    place.phone = afterColon(attr(phoneEl, "aria-label"));
    place.phone_international = phoneEl.getAttribute("data-item-id")!.slice("phone:tel:".length) || undefined;
  }
  const plus = afterColon(attr(item("oloc"), "aria-label"));
  if (plus) place.plus_code = plus;
  const oh = attr(item("oh"), "aria-label");
  const state = oh.replace(/\s*·\s*See more hours$/i, "").trim() || text(main.querySelector(".ZDu9vd"));
  if (state) place.open_state = state;

  const hours = parseHours(main);
  if (hours.length) place.hours = hours;

  const histogram: Record<string, number> = {};
  for (const tr of main.querySelectorAll("tr.BHOKXe[aria-label]")) {
    const m = attr(tr, "aria-label").match(/^(\d)\s+stars?,\s*([\d,]+)/);
    if (m) histogram[m[1]!] = num(m[2])!;
  }
  if (Object.keys(histogram).length) place.rating_histogram = histogram;

  const topics: ReviewTopic[] = [];
  for (const b of main.querySelectorAll("button.y8MoVd[aria-label]")) {
    const m = attr(b, "aria-label").match(/^(.+), mentioned in ([\d,]+) reviews?$/);
    if (m) topics.push({ topic: m[1]!, mentions: num(m[2])! });
  }
  if (topics.length) place.review_topics = topics;

  const quotes = [...main.querySelectorAll("a.B8AOT[aria-label]")]
    .map((a) => attr(a, "aria-label").match(/wrote "(.+)"$/)?.[1])
    .filter((q): q is string => !!q);
  if (quotes.length) place.review_highlights = quotes;

  place.reviews = parseReviews(main);
  return place;
}

/** Enough of CSS.escape for an attribute value in double quotes. */
function CSS_escape(s: string): string {
  return s.replace(/["\\]/g, "\\$&");
}
