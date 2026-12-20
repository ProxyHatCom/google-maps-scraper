#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { closeBrowsers, searchPlaces } from "./scrape.js";
import type { SearchResult } from "./types.js";
import { VERSION } from "./version.js";

const HELP = `google-maps-scraper ${VERSION} — Google Maps places, details and reviews as JSON, from a real Chrome.

Usage:
  google-maps-scraper "<query>" [options]

Options:
  --country <cc>   country of the exit IP (us, gb, de ...)        default us
  --limit <n>      most places to return, 1-200                     default 20
  --details        open each place: phone, website, hours, rating breakdown,
                   review topics and up to 5 reviews (≈3 s per place)
  --json           print JSON (default: a readable list)
  --csv <file>     also write the places to a CSV file
  -h, --help       this help

Examples:
  google-maps-scraper "coffee shops in austin tx" --limit 10
  google-maps-scraper "dentists in manchester" --country gb --details --json > dentists.json

Proxy (needed in practice: Google refuses most datacenter IPs):
  PROXYHAT_USERNAME + PROXYHAT_PASSWORD   or   PROXYHAT_API_KEY
  PROXY_URL=http://user:pass@host:port    any other HTTP proxy
Get residential IPs in 150+ countries: https://proxyhat.com/?ref=google-maps-scraper
`;

function printHuman(r: SearchResult): void {
  const out: string[] = [];
  out.push(`Google Maps ${r.country.toUpperCase()} · "${r.query}" · ${r.status} · ${(r.elapsed_ms / 1000).toFixed(1)}s · ${r.places.length} places`);
  if (r.error) out.push(`\nError: ${r.error}`);
  for (const p of r.places) {
    const stars = p.rating !== undefined ? ` ★ ${p.rating}${p.reviews_count !== undefined ? ` (${p.reviews_count})` : ""}` : "";
    out.push(`\n${String(p.position).padStart(2)}. ${p.name}${stars}${p.sponsored ? "  [Sponsored]" : ""}`);
    const line = [p.category, p.price, p.address].filter(Boolean).join(" · ");
    if (line) out.push(`    ${line}`);
    if (p.open_state) out.push(`    ${p.open_state}`);
    const d = p.details;
    const contact = [d?.phone ?? p.phone, d?.website ?? p.website].filter(Boolean).join(" · ");
    if (contact) out.push(`    ${contact}`);
    if (d) {
      if (d.review_topics?.length) out.push(`    Topics: ${d.review_topics.slice(0, 5).map((t) => `${t.topic} (${t.mentions})`).join(", ")}`);
      const rv = d.reviews[0];
      if (rv?.text) out.push(`    “${rv.text.length > 140 ? `${rv.text.slice(0, 139).trimEnd()}…` : rv.text}” — ${rv.author}`);
      if (d.reviews.length > 1) out.push(`    … ${d.reviews.length} reviews in --json`);
    }
  }
  if (r.limited_view && r.places.some((p) => p.details)) {
    out.push("\nGoogle shows signed-out visitors a limited view: up to 5 reviews per place.");
  }
  console.log(out.join("\n"));
}

const CSV_COLUMNS = [
  "position", "name", "category", "rating", "reviews_count", "price", "address", "phone", "website",
  "open_state", "latitude", "longitude", "place_id", "cid", "url", "sponsored",
] as const;

function toCsv(r: SearchResult): string {
  const cell = (v: unknown) => {
    if (v === undefined || v === null) return "";
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    let s = Array.isArray(v) ? v.join("; ") : String(v);
    // Text that a spreadsheet would run as a formula ("=HYPERLINK(…)" in a place name) is kept as text.
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = r.places.map((p) => {
    const row: Record<string, unknown> = { ...p, phone: p.details?.phone ?? p.phone, website: p.details?.website ?? p.website };
    return CSV_COLUMNS.map((c) => cell(row[c])).join(",");
  });
  return `${[CSV_COLUMNS.join(","), ...rows].join("\n")}\n`;
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      country: { type: "string" },
      limit: { type: "string" },
      details: { type: "boolean" },
      json: { type: "boolean" },
      csv: { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });
  if (values.version) return console.log(VERSION), 0;
  if (values.help || positionals.length === 0) return console.log(HELP), values.help ? 0 : 1;
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= 200)) {
    console.error("--limit must be a whole number from 1 to 200");
    return 1;
  }
  const tty = process.stderr.isTTY || !!process.env.GMS_DEBUG;
  try {
    const result = await searchPlaces(positionals.join(" "), {
      country: values.country,
      limit,
      details: values.details,
      log: (m) => tty && console.error(`· ${m}`),
    });
    if (values.json) console.log(JSON.stringify(result, null, 2));
    else printHuman(result);
    if (values.csv) writeFileSync(values.csv, toCsv(result));
    return result.status === "ok" || result.status === "empty" ? 0 : result.status === "blocked" ? 2 : 1;
  } finally {
    await closeBrowsers();
  }
}

// Set the exit code rather than calling process.exit(): that can cut off output still being
// written to a pipe. The browsers are closed by then, so the process ends on its own.
main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  },
);
