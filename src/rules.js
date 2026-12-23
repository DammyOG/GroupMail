// A short list of generic, high-precision patterns that hold for almost
// anyone's inbox. They only fire when they are near-certain; everything
// else is left to what GroupMail has learned from this mailbox, or to the
// AI model.
//
// Each rule returns a category name or null. Rules whose category the user
// has removed in Settings are skipped.

const SOCIAL_DOMAINS = [
  "linkedin.com", "facebookmail.com", "instagram.com", "snapchat.com",
  "x.com", "twitter.com", "discord.com", "reddit.com", "redditmail.com",
  "pinterest.com", "threads.net", "tiktok.com",
];

const DEV_DOMAINS = [
  "github.com", "gitlab.com", "vercel.com", "netlify.com", "render.com",
  "circleci.com", "sentry.io", "heroku.com", "atlassian.net",
];

const PROMO_WORDS =
  /(\d+\s?% off|\bsale\b|\bdeals?\b|\bcoupon|promo code|use code|w\/ code|free shipping|\bbogo\b|limited time|ends tonight|flash sale|black friday|cyber monday|save \$|\$\d+ off|special offer|shop now)/i;

const SECURITY =
  /(new (sign[- ]?in|login|device)|security (alert|update|code)|verify your (email|account|identity)|verification code|one[- ]time (pass)?code|password (reset|changed)|two[- ]factor|\b2fa\b|suspicious (activity|sign)|shared some google account data|is using your account)/i;

const TERMS =
  /(updat\w* (to )?(our|its) (terms|privacy|user agreement|usage policy|policies)|privacy (notice|policy) (update|changes)|terms of (service|use) (update|changes))/i;

const ORDER =
  /(order (confirmed|received|#|number|is confirmed)|your order|\breceipt\b|has shipped|out for delivery|been delivered|package (is|was|has)|on its way|tracking number)/i;

const JOB =
  /(\bintern(ship)?\b|job alert|jobs? (for you|matching|recommendations)|\bhiring\b|software engineer|\bdeveloper\b|recruit(er|ing)|your application|application (received|status|update)|thank you for applying|interview (invitation|request|scheduled)|offer letter)/i;

const INVESTING =
  /(recurring investment|\bdividends?\b|brokerage|your portfolio|shares of|order (was )?(filled|executed)|trade confirmation|\broth ira\b|\b401\(?k\)?)/i;

// Gated on Gmail's Promotions tab, so apartment-listing and car-lease ads
// don't land in Home.
const HOME =
  /(\brent (payment|is due|due|reminder|receipt|charged)|\byour rent\b|\blease (renewal|agreement|offer|expir)|renew your lease|\bresident portal\b|\bresidents?\b.*\b(notice|update|reminder)|maintenance request|work order|\bmove[- ](in|out)\b|\blandlord\b|renters? insurance|pet screening|\butilit(y|ies)\b|\belectric(ity)?\b.*\b(bill|usage|update|use)|you used .*\belectricity\b|\b(water|gas|power|energy) (bill|usage))/i;

const STATEMENT =
  /(statement is (available|ready)|payment (is scheduled|received|confirmation)|thank you for your payment|direct deposit|zelle|balance is low|autopay|automatic payment|deposit(ed)? (has been made|was credited|to your account))/i;

// "strong" rules describe what one particular email is about, so they win
// even over a sender's history (a shop that mostly sends ads still sends real
// shipping updates). The others only apply to senders GroupMail hasn't
// learned yet.
export const RULES = [
  {
    id: "security",
    strong: true,
    category: "Accounts & Security",
    test: (e) => SECURITY.test(e.subject) || TERMS.test(e.subject),
  },
  {
    id: "home",
    strong: true,
    category: "Home",
    test: (e) => e.gmailCategory !== "CATEGORY_PROMOTIONS" && HOME.test(`${e.subject} ${e.sender.domain}`),
  },
  {
    id: "investing",
    strong: true,
    category: "Investing",
    test: (e) => e.gmailCategory !== "CATEGORY_PROMOTIONS" && INVESTING.test(e.subject),
  },
  {
    id: "order",
    strong: true,
    category: "Orders & Receipts",
    test: (e) => e.gmailCategory !== "CATEGORY_PROMOTIONS" || /has shipped|out for delivery|been delivered|on its way/i.test(e.subject)
      ? ORDER.test(e.subject)
      : false,
  },
  {
    id: "job",
    strong: true,
    category: "Career",
    test: (e) => JOB.test(e.subject) && !PROMO_WORDS.test(e.subject),
  },
  {
    id: "social-network",
    category: "Social",
    test: (e) => SOCIAL_DOMAINS.includes(e.sender.rootDomain) && !/shop|seller/i.test(e.sender.domain),
  },
  {
    id: "dev-notification",
    category: "Dev & Tech",
    test: (e) =>
      DEV_DOMAINS.includes(e.sender.rootDomain) &&
      e.gmailCategory !== "CATEGORY_PROMOTIONS" &&
      /(run failed|build|deploy|pull request|issue|workflow|\[[\w.-]+\/[\w.-]+\])/i.test(e.subject),
  },
  {
    id: "money",
    category: "Money",
    test: (e) => e.gmailCategory !== "CATEGORY_PROMOTIONS" && STATEMENT.test(e.subject),
  },
  {
    id: "promo-tab-with-promo-words",
    category: "Promotions",
    test: (e) => e.gmailCategory === "CATEGORY_PROMOTIONS" && PROMO_WORDS.test(`${e.subject} ${e.snippet}`),
  },
];

export function applyRules(email, categoryNames, { strongOnly = false } = {}) {
  const allowed = new Set(categoryNames);
  for (const rule of RULES) {
    if (strongOnly && !rule.strong) continue;
    if (allowed.has(rule.category) && rule.test(email)) {
      return { label: rule.category, source: `rule:${rule.id}` };
    }
  }
  return null;
}
