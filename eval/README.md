# Evaluating GroupMail

Two scripts, both plain Node (20+), no dependencies.

| Script | What it does | Needs a key |
| --- | --- | --- |
| `evaluate.mjs dataset.json [--climb]` | Scores v1's labels (if the data has them) and v2's on-device stage on the test split. `--climb` tunes the on-device settings by hill climbing with 5-fold cross-validation over train + val, never test. | No |
| `llmEval.mjs dataset.json --provider anthropic --model claude-haiku-5-5 [--old]` | Scores the whole v2 pipeline, AI included, on the test split, or v1's one-request-per-email prompt with `--old`. Prints tokens and cost. | Yes (`ANTHROPIC_API_KEY` or `OPENAI_API_KEY`) |

## Dataset format

A JSON array; see `sample.json` (made-up emails):

```json
{ "fromName": "Acme", "fromEmail": "orders@acme.example", "subject": "Your order has shipped",
  "snippet": "Track your package", "gmailCategory": "CATEGORY_UPDATES",
  "split": "train", "truth": "Orders & Receipts", "oldLabel": "Shopping" }
```

`truth` is the right category, labeled by hand. `oldLabel` (optional) is the
label version 1 gave the email, which `evaluate.mjs` maps onto the new
categories with `oldTaxonomy.mjs` to get a "before" score.

**Keep real datasets out of this repo.** It's public, and real emails carry
names, addresses and private details.

## How the numbers in the main README were made

- 306 emails from one inbox that v1 had already labeled, with sender,
  subject, preview, Gmail tab and v1's label.
- Two independent labelers sorted every email using the category
  definitions in `src/categories.js`; they agreed on 96%, and the 12
  disagreements were settled by hand.
- Random split: 153 train, 45 validation, 108 test (seed 42).
- The rule fixes in `src/rules.js` came from errors on train and
  validation only. Settings were picked by hill climbing on
  cross-validation; test was scored once at the end.
- Caveat: 306 emails from one inbox is small, so treat a point or two
  either way as noise.
