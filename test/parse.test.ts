import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { classifyMapsPage, cleanPlaceUrl, idsFromUrl, parseHours, parsePlace, parseResults, parseReviews } from "../src/parse.js";
import { parseHTML } from "linkedom";

const fx = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

describe("idsFromUrl", () => {
  it("reads data_id, cid, coordinates and place_id from a place link", () => {
    const href =
      "https://www.google.com/maps/place/Epoch+Coffee/data=!4m7!3m6!1s0x8644ca6bc309e81b:0x1f1a903bbb66839!8m2!3d30.3186037!4d-97.7245402!16s%2Fg%2F1v76_180!19sChIJG-gJw2vKRIYROWi2uwOp8QE?authuser=0&hl=en&rclk=1";
    expect(idsFromUrl(href)).toEqual({
      data_id: "0x8644ca6bc309e81b:0x1f1a903bbb66839",
      cid: BigInt("0x1f1a903bbb66839").toString(),
      latitude: 30.3186037,
      longitude: -97.7245402,
      place_id: "ChIJG-gJw2vKRIYROWi2uwOp8QE",
    });
    expect(cleanPlaceUrl(href)).toBe(
      "https://www.google.com/maps/place/Epoch+Coffee/data=!4m7!3m6!1s0x8644ca6bc309e81b:0x1f1a903bbb66839!8m2!3d30.3186037!4d-97.7245402!16s%2Fg%2F1v76_180!19sChIJG-gJw2vKRIYROWi2uwOp8QE?hl=en",
    );
  });

  it("returns nothing for a URL without a data blob", () => {
    expect(idsFromUrl("https://www.google.com/maps/search/pizza?hl=en")).toEqual({});
  });
});

describe("classifyMapsPage", () => {
  it("tells results, place and refusal pages apart", () => {
    expect(classifyMapsPage("https://www.google.com/maps/search/x", fx("search-coffee-austin.html"))).toBe("results");
    expect(classifyMapsPage("https://www.google.com/maps/place/x", fx("place-hours-table.html"))).toBe("place");
    expect(classifyMapsPage("https://www.google.com/sorry/index?continue=x", fx("sorry.html"))).toBe("sorry");
    expect(classifyMapsPage("https://consent.google.com/ml?continue=x", "<html></html>")).toBe("consent");
    expect(classifyMapsPage("https://www.google.com/maps/place/x", "<h1 class='DUwDvf'>Joe</h1>")).toBe("place");
    expect(classifyMapsPage("https://www.google.com/maps/search/x", fx("search-no-results.html"))).toBe("empty");
    expect(classifyMapsPage("https://www.google.com/maps/search/x", "<div role='main'>Google Maps can’t find x</div>")).toBe("empty");
    expect(classifyMapsPage("https://www.google.com/maps/search/x", "<div role='main'></div>")).toBe("unknown");
  });
});

describe("parseResults", () => {
  it("never takes an icon glyph for a card field", () => {
    // A card line can end in the accessibility icon when the place has no street address.
    const { document } = parseHTML(fx("search-coffee-austin.html"));
    const icon = document.querySelector('div[role="article"] span.google-symbols[role="img"]')!;
    const row = icon.parentElement!.parentElement!;
    while (row.lastElementChild && !row.lastElementChild.contains(icon)) row.lastElementChild.remove();
    const pages = [document.toString(), fx("search-coffee-austin.html"), fx("search-pizza-brooklyn-ads.html")];
    for (const html of pages) {
      for (const p of parseResults(html).places) {
        for (const v of Object.values(p)) if (typeof v === "string") expect(v).not.toMatch(/\p{Co}/u);
      }
    }
  });

  it("drops places Maps repeats further down the list and keeps positions gapless", () => {
    const { document } = parseHTML(fx("search-coffee-austin.html"));
    const feed = document.querySelector('div[role="feed"]')!;
    const cards = feed.querySelectorAll('div[role="article"]');
    feed.appendChild(cards[1]!.cloneNode(true));
    feed.appendChild(cards[0]!.cloneNode(true));
    const { places } = parseResults(document.toString());
    expect(places).toHaveLength(7);
    expect(places.map((p) => p.position)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(new Set(places.map((p) => p.data_id)).size).toBe(7);
  });

  it("parses organic places with rating, category, address, description and status", () => {
    const { places, limited_view, end_of_list } = parseResults(fx("search-coffee-austin.html"));
    expect(places).toHaveLength(7);
    expect(limited_view).toBe(true);
    expect(end_of_list).toBe(false);
    expect(places.map((p) => p.position)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const [jo, epoch] = places;
    expect(jo).toMatchObject({
      name: "Jo's Coffee – South Congress",
      rating: 4.4,
      reviews_count: 2028,
      category: "Coffee shop",
      address: "1300 S Congress Ave",
      description: "Coffee & snacks in a vibrant space",
      open_state: "Open · Closes 7 PM",
      sponsored: false,
    });
    expect(jo!.place_id).toMatch(/^ChIJ/);
    expect(jo!.latitude).toBeCloseTo(30.25, 1);
    expect(epoch).toMatchObject({ name: "Epoch Coffee", rating: 4.5, reviews_count: 2552, open_state: "Open 24 hours" });
    // A place without an editorial summary has no description, not its status.
    expect(places[2]).toMatchObject({ name: "Klerje Coffee", open_state: "Open · Closes 4 PM" });
    expect(places[2]!.description).toBeUndefined();
    for (const p of places) expect(p.url).not.toMatch(/authuser|g_ep|rclk/);
  });

  it("marks sponsored places and keeps them in position order", () => {
    const { places } = parseResults(fx("search-pizza-brooklyn-ads.html"));
    expect(places.slice(0, 3).map((p) => [p.name, p.sponsored])).toEqual([
      ["Eddie's Pizza", true],
      ["Domino's Pizza", true],
      ["Brooklyn DOP", false],
    ]);
    expect(places[0]).toMatchObject({ category: "Pizza restaurant", address: "2048 Hillside Avenue", rating: 4.5, reviews_count: 745 });
    expect(places.filter((p) => !p.sponsored)).toHaveLength(5);
  });
});

describe("parsePlace", () => {
  it("reads contact details, rating breakdown, review topics, highlights and reviews", () => {
    const p = parsePlace(
      fx("place-overview.html"),
      "https://www.google.com/maps/place/Brooklyn+DOP/data=!4m7!3m6!1s0x89c25b0ef2b3c1a5:0x6e4f0ad41e3a9d1b!8m2!3d40.6752!4d-73.9809!16s%2Fg%2F11?hl=en&entry=ttu",
    )!;
    expect(p).toMatchObject({
      name: "Brooklyn DOP",
      rating: 4.5,
      reviews_count: 638,
      category: "Pizza restaurant",
      address: "237 5th Ave, Brooklyn, NY 11215",
      phone: "(347) 599-1913",
      phone_international: "+13475991913",
      plus_code: "M2G9+3H Brooklyn, New York",
      open_state: "Open · Closes 9 PM",
      rating_histogram: { "5": 493, "4": 58, "3": 22, "2": 12, "1": 53 },
      latitude: 40.6752,
      url: "https://www.google.com/maps/place/Brooklyn+DOP/data=!4m7!3m6!1s0x89c25b0ef2b3c1a5:0x6e4f0ad41e3a9d1b!8m2!3d40.6752!4d-73.9809!16s%2Fg%2F11?hl=en",
    });
    expect(p.website).toMatch(/^https?:\/\/(www\.)?brooklyndop\.com/);
    expect(p.review_topics).toContainEqual({ topic: "crispy crust", mentions: 20 });
    expect(p.review_topics!.some((t) => /All reviews|more Topics/.test(t.topic))).toBe(false);
    expect(p.review_highlights).toHaveLength(3);
    expect(p.review_highlights![0]).toBe("The Regular slice was delightful with a thin, crispy crust of flavorful dough.");
    expect(p.reviews).toHaveLength(3);
    expect(p.reviews[0]).toMatchObject({
      author: "Slice Lord",
      author_info: "Local Guide · 95 reviews · 105 photos",
      rating: 5,
      date: "a week ago",
      photos: 1,
    });
    expect(p.reviews[0]!.author_url).toMatch(/^https:\/\/www\.google\.com\/maps\/contrib\/\d+\/reviews$/);
    expect(p.reviews[0]!.text).toMatch(/^always good, plenty of options/);
  });

  it("takes the place name, not the sponsored heading, as the name", () => {
    const p = parsePlace(fx("place-overview-sponsored-h1.html"))!;
    expect(p.name).toBe("Best Pizza");
    expect(p.reviews).toHaveLength(3);
  });

  it("reads the weekly hours table", () => {
    const p = parsePlace(fx("place-hours-table.html"))!;
    expect(p.name).toBe("Jo's Coffee – South Congress");
    expect(p.hours).toHaveLength(7);
    expect(p.hours).toContainEqual({ day: "Monday", hours: "7 AM–7 PM" });
    expect(p.website).toMatch(/joscoffee\.com/);
    expect(p.phone).toBe("(512) 852-2300");
  });

  it("leaves the URL empty when the page URL is not given", () => {
    expect(parsePlace(fx("place-overview.html"))!.url).toBe("");
  });

  it("returns null when no place is open", () => {
    expect(parsePlace(fx("search-coffee-austin.html"))).toBeNull();
  });
});

describe("parseReviews", () => {
  it("reads the five reviews of the Reviews tab with owner responses", () => {
    const { document } = parseHTML(fx("place-reviews-tab.html"));
    const reviews = parseReviews(document as unknown as Document);
    expect(reviews.map((r) => r.author)).toEqual(["Slice Lord", "Henry O", "JungJim 1776", "George Luckas", "Denise Brown"]);
    expect(reviews.map((r) => r.rating)).toEqual([5, 5, 5, 4, 5]);
    const henry = reviews[1]!;
    expect(henry.owner_response?.text).toMatch(/^You ordered from us/);
    expect(henry.owner_response?.date).toBe("2 months ago");
    // The owner's reply is not part of the review text.
    expect(henry.text).not.toMatch(/You ordered from us/);
    expect(new Set(reviews.map((r) => r.review_id)).size).toBe(5);
  });
});

describe("parseHours", () => {
  it("reads the week from the Hours pane the open-state row opens", () => {
    const hours = parseHours(fx("hours-pane.html"));
    expect(hours).toHaveLength(7);
    expect(hours[0]).toEqual({ day: "Sunday", hours: "11 AM–11 PM" });
  });

  it("keeps holiday remarks out of the weekday", () => {
    const place = parsePlace(fx("place-holiday-hours.html"))!;
    expect(place.name).toBe("Supreme pizza NY");
    const days = place.hours!.map((h) => h.day);
    expect(days).toEqual(["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]);
    expect(place.hours![4]).toEqual({ day: "Thursday", hours: "9 AM–3:30 AM", note: "Christmas Eve · Hours might differ" });
    expect(place.hours![0]!.note).toBeUndefined();
  });
});
