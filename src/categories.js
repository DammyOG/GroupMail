// The category set GroupMail sorts into. Fewer, clearly separated buckets
// beat a long list of near-synonyms: the old 50-label list had Finance,
// Banking, Bills and Investments side by side with no definitions, so the
// model picked a different one for the same kind of mail from run to run.
//
// Every description is sent to the AI model, so it doubles as the spec of
// what belongs where. Users can rename, recolour, describe, add or remove
// categories in Settings; this list is only the default.

export const LABEL_PREFIX = "GroupMail";

export const DEFAULT_CATEGORIES = [
  {
    name: "Money",
    color: "#16a766",
    textColor: "#ffffff",
    description:
      "My bank, cards, payments, transfers, Zelle, deposits, balances, statements, loans, bills, credit score alerts, taxes, invoices I pay. Rent and utility bills go to Home.",
  },
  {
    name: "Home",
    color: "#a46a21",
    textColor: "#ffffff",
    description:
      "Where I live: rent and lease, renewals, my apartment or resident portal, landlord or property manager, maintenance requests, move-in and move-out, renters insurance, building pet screening, utilities (electric, gas, water, internet) and their usage reports.",
  },
  {
    name: "Investing",
    color: "#2a9c68",
    textColor: "#ffffff",
    description:
      "My brokerage, retirement and investment accounts: trade confirmations, recurring investments, portfolio, dividend and margin notices. Not trading-course or investing-app marketing.",
  },
  {
    name: "Orders & Receipts",
    color: "#fad165",
    textColor: "#000000",
    description:
      "Something I bought: order confirmations, receipts, shipping and delivery updates, parking or food order receipts, ticket purchase receipts.",
  },
  {
    name: "Promotions",
    color: "#ffad47",
    textColor: "#000000",
    description:
      "Marketing whose main aim is to get me to buy, sign up or come back: sales, discounts, coupons, deals, offers, card or loan offers, referral bonuses, product launches, giveaways, get-rich pitches, upsells from services I use. A brand's \"newsletter\" that is mostly products, prices or a call to buy belongs here.",
  },
  {
    name: "Newsletters",
    color: "#a479e2",
    textColor: "#ffffff",
    description:
      "Mail I read for its content: digests, blogs, Substack, news, community or club updates, product changelogs, market commentary. If most of it is products, prices or a call to buy, it is Promotions, even when it calls itself a newsletter.",
  },
  {
    name: "Career",
    color: "#4a86e8",
    textColor: "#ffffff",
    description:
      "Job search and work: applications, recruiters, job alerts and boards, job newsletters, interviews, offers, onboarding, internship or new-hire logistics, my employer's HR.",
  },
  {
    name: "School & Learning",
    color: "#285bac",
    textColor: "#ffffff",
    description:
      "School or university, classes, coursework, programs, online courses, learning platforms and tutoring apps, hackathons and learning challenges.",
  },
  {
    name: "Social",
    color: "#f691b3",
    textColor: "#000000",
    description:
      "Social network and community notifications: LinkedIn activity (posts, connection suggestions), Instagram, Facebook, X, Snapchat, Discord, Reddit, game and hobby communities.",
  },
  {
    name: "Accounts & Security",
    color: "#fb4c2f",
    textColor: "#ffffff",
    description:
      "Sign-in and new-device alerts, verification, passwords, 2FA, apps given access to my account, required security updates, terms, privacy and policy changes, account notices.",
  },
  {
    name: "Travel",
    color: "#6d9eeb",
    textColor: "#ffffff",
    description:
      "Flights, hotels, trips, travel reservations, flight price tracking, visas, rental cars.",
  },
  {
    name: "Events & Fun",
    color: "#b694e8",
    textColor: "#ffffff",
    description:
      "Events I'm going to or went to: tickets issued, RSVPs, reminders, post-event feedback, scores, fantasy sports and game accounts. Event marketing goes to Promotions.",
  },
  {
    name: "Health & Insurance",
    color: "#43d692",
    textColor: "#000000",
    description:
      "Healthcare, pharmacy, insurance coverage, billing and explanation of benefits, health plan enrollment.",
  },
  {
    name: "Personal",
    color: "#e07798",
    textColor: "#ffffff",
    description:
      "Written personally by a real person to me: friends, family, classmates, people forwarding something, personal group threads.",
  },
  {
    name: "Dev & Tech",
    color: "#666666",
    textColor: "#ffffff",
    description:
      "Developer and tool notifications: GitHub, CI runs, cloud providers, API services and dev tools I use. Their newsletters go to Newsletters, their sales to Promotions.",
  },
];

// Gmail only accepts label colours from its own palette, so every colour
// here comes from it (https://developers.google.com/gmail/api/reference/rest/v1/users.labels).
// New categories added in Settings cycle through this list.
export const CATEGORY_PALETTE = [
  ["#16a766", "#ffffff"], ["#4a86e8", "#ffffff"], ["#ffad47", "#000000"],
  ["#a479e2", "#ffffff"], ["#fb4c2f", "#ffffff"], ["#f691b3", "#000000"],
  ["#43d692", "#000000"], ["#fad165", "#000000"], ["#285bac", "#ffffff"],
  ["#e07798", "#ffffff"], ["#6d9eeb", "#ffffff"], ["#666666", "#ffffff"],
  ["#a46a21", "#ffffff"],
];

// Default categories added after a release, so people who already edited
// their category list still get them once (see settings.js). A category
// listed here that the user later deletes stays deleted.
export const ADDED_DEFAULTS = ["Home"];

export function gmailLabelName(categoryName) {
  return `${LABEL_PREFIX}/${categoryName}`;
}

export function isGroupMailLabelName(labelName) {
  return labelName === LABEL_PREFIX || labelName.startsWith(`${LABEL_PREFIX}/`);
}

export function categoryFromLabelName(labelName) {
  return isGroupMailLabelName(labelName)
    ? labelName.slice(LABEL_PREFIX.length + 1)
    : null;
}

// Case- and punctuation-insensitive lookup, so "orders and receipts",
// "Orders & Receipts." or "1: Money" all land on the real category
// instead of falling through to a catch-all.
export function makeCategoryMatcher(categories) {
  const key = (s) =>
    String(s)
      .toLowerCase()
      .replace(/&/g, "and")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const byKey = new Map(categories.map((c) => [key(c.name), c.name]));

  return function match(raw) {
    if (!raw) return null;
    const cleaned = key(String(raw).replace(/^\s*\d+\s*[:.)-]\s*/, ""));
    if (byKey.has(cleaned)) return byKey.get(cleaned);
    // Accept a reply that names exactly one category inside extra words.
    const hits = [...byKey.keys()].filter((k) => cleaned.includes(k));
    return hits.length === 1 ? byKey.get(hits[0]) : null;
  };
}

// The label names the pre-2.0 extension created at the top level of the
// user's label list. Only these exact names are ever offered for cleanup,
// so labels the user made themselves are never touched.
export const LEGACY_LABEL_NAMES = [
  "Work", "Personal", "Family", "Friends", "Finance", "Banking", "Bills",
  "Investments", "Job Applications", "Taxes", "Shopping", "Receipts",
  "Promotions", "Coupons", "Newsletters", "Social Media", "LinkedIn",
  "Twitter", "Facebook", "Travel", "Flights", "Hotels", "Car Rentals",
  "Healthcare", "Medical Bills", "Appointments", "Insurance",
  "Subscriptions", "Entertainment", "Movies", "Music", "Streaming Services",
  "Online Courses", "Education", "School", "University", "Tech",
  "Software Updates", "Security Alerts", "Customer Support", "Junk",
  "Scam Alerts", "Priority", "To-Do", "Follow-Up", "Events", "Meetings",
  "Deadlines", "Updates", "Random",
];
