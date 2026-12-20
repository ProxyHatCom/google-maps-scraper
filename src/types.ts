/** One place as Google Maps lists it in search results. */
export interface Place {
  /** 1-based position in the list, sponsored places included. */
  position: number;
  name: string;
  /** Google place ID (`ChIJ…`), usable with the Places API and `place_id:` URLs. */
  place_id?: string;
  /** Maps feature ID (`0x…:0x…`). */
  data_id?: string;
  /** Customer ID (decimal), the second half of `data_id`: `https://maps.google.com/?cid=<cid>`. */
  cid?: string;
  /** Link to the place on Google Maps, without tracking parameters. */
  url: string;
  latitude?: number;
  longitude?: number;
  rating?: number;
  reviews_count?: number;
  category?: string;
  address?: string;
  /** Price level or range as shown, e.g. `$$` or `$10–20`. */
  price?: string;
  /** One-line editorial summary, e.g. "Hip coffee shop with light bites". */
  description?: string;
  /** Open status as shown, e.g. "Open · Closes 7 PM". */
  open_state?: string;
  phone?: string;
  /** Service options, e.g. ["Dine-in", "Takeout"]. */
  service_options?: string[];
  sponsored: boolean;
}

export interface OpeningHours {
  day: string;
  /** As shown, e.g. "7 AM–7 PM", "Open 24 hours", "Closed". */
  hours: string;
  /** Holiday and similar remarks, e.g. "Christmas Eve · Hours might differ". */
  note?: string;
}

export interface ReviewTopic {
  topic: string;
  mentions: number;
}

export interface Review {
  review_id: string;
  author: string;
  /** Reviewer's public Google Maps contributions page. */
  author_url?: string;
  /** e.g. "Local Guide · 95 reviews · 105 photos". */
  author_info?: string;
  rating?: number;
  /** Relative date as shown, e.g. "2 months ago". */
  date?: string;
  text?: string;
  photos: number;
  owner_response?: { text: string; date?: string };
}

/** What the place panel shows: everything in `Place` plus details. */
export interface PlaceDetails extends Omit<Place, "position" | "sponsored"> {
  /** Phone in international format when Google gives one, e.g. "+13475991913". */
  phone_international?: string;
  website?: string;
  plus_code?: string;
  hours?: OpeningHours[];
  /** Number of reviews per star, e.g. `{ "5": 493, "4": 58, … }`. */
  rating_histogram?: Record<string, number>;
  /** Topics Google picked from the reviews, with how many reviews mention each. */
  review_topics?: ReviewTopic[];
  /** Short quotes Google highlights from reviews. */
  review_highlights?: string[];
  /** The reviews Google shows without signing in: up to 5, newest-relevant first. */
  reviews: Review[];
}

/** Kind of page Google returned. */
export type PageKind = "results" | "place" | "empty" | "sorry" | "consent" | "unknown";

export interface SearchResult {
  status: "ok" | "empty" | "blocked" | "error";
  query: string;
  country: string;
  /** The Maps URL that was opened. */
  maps_url: string;
  /**
   * With `details`, each place carries them under `details`. A query that names one place opens
   * it directly, and then its contact info, hours and the like sit on the place itself.
   */
  places: (Place & Partial<Omit<PlaceDetails, "reviews">> & { details?: PlaceDetails })[];
  /** Google said "You've reached the end of the list." */
  end_of_list: boolean;
  /**
   * Google Maps showed "You're seeing a limited view of Google Maps", which it does for signed-out
   * visitors: up to 5 reviews per place and no review sorting or paging.
   */
  limited_view: boolean;
  /** Browsers (exit IPs) tried. */
  exits: number;
  elapsed_ms: number;
  error?: string;
}
