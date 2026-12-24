<h1 align="center">google-maps-scraper</h1>

<p align="center">
  <b>Scrape Google Maps places to JSON or CSV — from a real Chrome, on your machine, free.</b><br>
  Name, rating, reviews count, category, address, phone, website, opening hours, coordinates, place ID,<br>rating breakdown, review topics and the reviews Google shows. CLI and Node library.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/google-maps-places-scraper"><img src="https://img.shields.io/npm/v/google-maps-places-scraper?color=cb3837" alt="npm"></a>
  <a href="https://github.com/ProxyHatCom/google-maps-scraper/actions/workflows/ci.yml"><img src="https://github.com/ProxyHatCom/google-maps-scraper/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/npm/l/google-maps-places-scraper" alt="MIT"></a>
</p>

<p align="center"><img src="docs/demo.gif" alt="google-maps-scraper listing pizza places in Brooklyn with phones, hours and reviews" width="760"><br><sub>Recorded live; pauses are shortened.</sub></p>

Google Maps has no plain HTML to fetch: the list is drawn by JavaScript, plain HTTP clients get a consent wall or a captcha, and the Places API bills per request. This tool opens Maps in a real, headed Chrome ([Patchright](https://github.com/Kaliiiiiiiiii-Vinyzu/patchright)), scrolls the results like a person would, opens each place if you ask for details, and gives you clean JSON. It runs on the same engine as [google-serp-api](https://github.com/ProxyHatCom/google-serp-api).

## Quick start

You need Node 20+ and Google Chrome (or run `npx patchright install chrome`). On a server without a screen install Xvfb (`apt install xvfb`).

```bash
npx google-maps-places-scraper "coffee shops in austin tx" --limit 10
```

That takes 15–30 s: Chrome starts, Maps loads, the list scrolls. Add `--details` for phone, website, hours, the rating breakdown, review topics and reviews (about 3 s more per place), and `--json` or `--csv places.csv` to keep the data:

```bash
npx google-maps-places-scraper "dentists in manchester" --country gb --limit 20 --details --json > dentists.json
npx google-maps-places-scraper "plumbers in denver co" --limit 50 --csv plumbers.csv
```

From a home connection it works without a proxy until Google starts asking for captchas. From a VPS or cloud server you need residential IPs, because Google refuses almost every datacenter IP. Any HTTP proxy works (`PROXY_URL`); with [ProxyHat](https://proxyhat.com/?utm_source=github&utm_medium=referral&utm_campaign=google-maps-scraper) you get residential IPs in 150+ countries, and the tool switches to a fresh IP when Google refuses one:

```bash
export PROXYHAT_API_KEY=...            # or PROXYHAT_USERNAME + PROXYHAT_PASSWORD
```

| Option | Meaning | Default |
|---|---|---|
| `--country` | country of the exit IP: `us`, `gb`, `de` … | `us` |
| `--limit` | most places to return, 1–200 | `20` |
| `--details` | open each place: phone, website, hours, rating breakdown, review topics, up to 5 reviews | off |
| `--json` | print JSON instead of a readable list | off |
| `--csv <file>` | also write the places to a CSV file (opens in Excel and Google Sheets) | — |

The exit code is `0` when the search went through (even with no places found), `2` when Google refused every IP, and `1` on other errors.

## What you get

```jsonc
{
  "status": "ok",
  "query": "pizza in brooklyn",
  "places": [
    {
      "position": 3,
      "name": "Juliana’s",
      "rating": 4.6,
      "reviews_count": 7133,
      "category": "Pizza restaurant",
      "address": "19 Old Fulton St",
      "open_state": "Open · Closes 9 PM",
      "latitude": 40.7027467, "longitude": -73.9934349,
      "place_id": "ChIJ…", "cid": "10575318337310560516", "data_id": "0x89c25a30b6f90a01:0x92c313ff52121104",
      "url": "https://www.google.com/maps/place/…",
      "sponsored": false,
      "details": {                          // with --details
        "address": "19 Old Fulton St, Brooklyn, NY 11201",
        "phone": "(718) 596-6700", "phone_international": "+17185966700",
        "website": "https://www.julianaspizza.com/",
        "plus_code": "P234+3J Brooklyn, New York",
        "hours": [ { "day": "Sunday", "hours": "11:30 AM–3:15 PM, 4–9 PM" }, …,
                   { "day": "Thursday", "hours": "11:30 AM–3:15 PM, 4–9 PM",
                     "note": "Christmas Eve · Hours might differ" }, … ],
        "rating_histogram": { "1": 166, "2": 134, "3": 427, "4": 1234, "5": 5172 },
        "review_topics": [ { "topic": "white pizza", "mentions": 80 }, { "topic": "NYC pizza", "mentions": 47 }, … ],
        "review_highlights": [ "Cosy atmosphere, speedy service and yummy pizza.", … ],
        "reviews": [
          { "review_id": "Ci9DQUlRQUNvZENodHljRjlv…", "author": "Leon T",
            "author_url": "https://www.google.com/maps/contrib/112055732544846425678/reviews",
            "author_info": "Local Guide · 281 reviews · 2,052 photos",
            "rating": 5, "date": "2 weeks ago", "photos": 4,
            "text": "Tried out this legendary pizza place on 5 Dec 2026. …" },
          …                                 // owner_response: { text, date } when the owner replied
        ]
      }
    }
  ],
  "end_of_list": false,
  "limited_view": true,
  "exits": 1,
  "elapsed_ms": 32300
}
```

<sub>Real values from 21 Dec 2026, trimmed with <code>…</code>.</sub>

Every field is described in [`src/types.ts`](src/types.ts). Fields Google does not show for a place are left out, not set to `null`. A query that names one place (`"juliana's pizza brooklyn ny"`) opens it directly: you get that one place with its phone, website and hours even without `--details`, but no `place_id`, because Maps does not put it in that page's link.

## Node library

```bash
npm install google-maps-places-scraper
```

```ts
import { searchPlaces, closeBrowsers } from "google-maps-places-scraper";

const result = await searchPlaces("coffee shops in austin tx", { limit: 10, details: true });
for (const place of result.places) console.log(place.name, place.rating, place.details?.phone);
await closeBrowsers(); // the browser stays open between searches until you close it
```

Options: `country`, `limit`, `details`, `timeoutMs`, `maxExits` (how many IPs to try), `log` (progress messages). The parsers are exported too (`parseResults`, `parsePlace`, `parseReviews`, `parseHours`), if you fetch the HTML some other way.

## Good to know

- **Up to 5 reviews per place.** Google shows signed-out visitors a "limited view" of Maps: the 5 most relevant reviews, no sorting and no paging. The tool does not sign in to Google, so that is what you get; `limited_view: true` tells you Google said so. The rating, the reviews count, the per-star breakdown and the review topics cover all reviews.
- **Where you search from matters.** Maps reads an unclear query in light of the visitor's location: from an IP in Connecticut, "pizza in brooklyn" can mean Brooklyn, CT. Put the city and state or country in the query, and pick the exit country with `--country`. With ProxyHat you can also pin the exit to a region or city (`PROXYHAT_COUNTRY`, `PROXYHAT_REGION`, `PROXYHAT_CITY`, as in [google-serp-api](https://github.com/ProxyHatCom/google-serp-api#configuration)).
- **Sponsored places** come first in the list, as on Maps, with `sponsored: true`. Filter them out if you only want organic results.
- **How many places.** Maps stops a list at about 120 places (`end_of_list: true`). For more, split the area: "plumbers in denver co", "plumbers in aurora co" …
- **Traffic.** Map tiles, Street View and Google's logging calls are blocked, so a search of 20 places downloads about 0.7 MB; `--details` adds 0.02–0.7 MB per place (measured in December 2026).
- **Refusals.** When Google answers with a captcha or a consent wall, the tool moves to a fresh IP (up to 6 per search with a proxy). `exits` tells you how many it took.
- **Debugging.** `GMS_DEBUG=/some/dir` prints the time of each step and saves the HTML of every page; if a place fails, also its screenshot.
- **Fair use.** You are responsible for how you use the data and for respecting Google's terms where they apply to you. Reviews and reviewer names are personal data in many jurisdictions (GDPR and others): collect only what you need. This tool does not solve captchas — it avoids them by looking like an ordinary visitor.

## Running at scale

From one IP, Google Maps lets you run a handful of searches. Lead lists across many cities or daily monitoring of competitors' ratings need a pool of residential IPs that rotate per search and can be placed in the country or city you are researching. That is what [ProxyHat](https://proxyhat.com/?utm_source=github&utm_medium=referral&utm_campaign=google-maps-scraper) sells: residential proxies in 150+ countries, paid per GB. Set `PROXYHAT_API_KEY` and the tool handles the exits and country targeting itself.

## License

MIT © [ProxyHat](https://proxyhat.com/?utm_source=github&utm_medium=referral&utm_campaign=google-maps-scraper). Not affiliated with Google.
