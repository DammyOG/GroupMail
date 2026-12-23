# GroupMail

A Chrome extension (Manifest V3) that sorts Gmail into a short list of clear
labels, nested under **GroupMail** in your sidebar. It learns your senders
on your device, so most mail is sorted with no AI call at all, and it only
asks an AI model (Anthropic or OpenAI, your key) about emails it isn't sure
of. Every time you move an email to a different GroupMail label, it learns
from that too.

## How it sorts

1. **Clear patterns first.** Security alerts, shipping updates, job
   applications and a few others are recognised directly, even from a
   sender who usually sends something else.
2. **Your senders.** Once a sender has been sorted, their next email goes
   to the same place. Shared domains like gmail.com are never treated as
   one sender.
3. **A small text model** trained on what it has sorted so far handles
   emails it is at least 97% sure of.
4. **AI for the rest**, 20 emails per request, with a written definition of
   every category. Only the sender, subject, Gmail's ~200-character
   preview and which Gmail tab the email is in are sent.
5. **Your fixes.** Move an email to another GroupMail label in Gmail and
   GroupMail picks that up (hourly, and on every *Sort now*).

The default categories are Money, Home, Investing, Orders & Receipts,
Promotions, Newsletters, Career, School & Learning, Social, Accounts &
Security, Travel, Events & Fun, Health & Insurance, Personal and Dev &
Tech. Home covers rent, lease, landlord and utility mail. You can rename,
recolour, describe, add or remove them in Settings; if you already edited
your list, Home is added to it once, and stays gone if you delete it.

## How well it sorts

Measured on a hand-labeled set of 306 real emails (not in this repo), split
153 train / 45 validation / 108 test. Settings were tuned with
cross-validation on train + validation only; the test split was scored
once at the end. Run it yourself with `node eval/evaluate.mjs` (see
[eval/README.md](eval/README.md)).

| On the 108 test emails | Correct |
| --- | --- |
| Version 1 (its 50 labels mapped generously onto the new 14) | 84.3% |
| Version 2, on-device only, no AI at all | 81.5% |
| Version 2, AI only for the 11% it's unsure of (scored with v1's AI answers for those) | 87.0% |
| Version 2, the 89% it sorts on-device by itself | 90.6% |

The AI step with the new prompt wasn't scored here because that needs an
API key; `eval/llmEval.mjs` does it with yours.

## What it costs

Both providers price their small models at fractions of a cent per
thousand emails. With the batched prompt (~735 tokens of category
definitions shared by up to 20 emails, ~65 tokens per email):

| Model | Price per 1M tokens (in / out) | ~1,500 new emails a month* | 2,000-email backlog, once** |
| --- | --- | --- | --- |
| Claude Haiku 5.5 (default) | $0.10 / $0.50 | ~2¢ | ~1.5¢ |
| GPT-6 Luna | $0.10 / $0.50 | ~2¢ | ~1.5¢ |
| GPT-4o mini | $0.15 / $0.60 | ~3¢ | ~2¢ |
| Claude Haiku 4.5 | $1.00 / $5.00 | ~19¢ | ~14¢ |

\* assumes ~15% of new mail needs the AI, mostly one email per background
check. \*\* assumes half the backlog needs the AI on a fresh install.
Prices are each provider's published rates in December 2026.

## 🚀 Setup

This extension needs two things you must provide yourself: a **Google OAuth
client ID** for Gmail access, and an **OpenAI or Anthropic API key** for the emails GroupMail can't sort on its own. Neither
can be shipped in the repo — OAuth client IDs are bound to a specific
extension ID, and API keys are secrets.

### 1. Load the unpacked extension (to get your extension ID)

1. Go to `chrome://extensions/`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select this project folder.
4. Copy the **ID** Chrome shows for the extension (a long string of
   letters) — you'll need it in the next step.

The extension will fail to sign in at this point — that's expected, it
still needs its own OAuth client ID.

### 2. Create a Google OAuth client ID

1. Go to the [Google Cloud Console](https://console.cloud.google.com/)
   and create a new project (or reuse one).
2. Under **APIs & Services → Library**, enable the **Gmail API** and the
   **People API**.
3. Under **APIs & Services → OAuth consent screen**, configure it as
   **External**, add your own Google account as a **test user**, and add
   these scopes: `.../auth/userinfo.profile`, `.../auth/gmail.labels`,
   `.../auth/gmail.modify`.
4. Under **APIs & Services → Credentials**, click **Create Credentials →
   OAuth client ID**, choose application type **Chrome Extension**, and
   paste in the extension ID you copied in step 1.
5. Copy the generated **Client ID**.

### 3. Wire the client ID into the extension

Open `manifest.json` and put the client ID from step 2 in `oauth2.client_id`. Then go back to `chrome://extensions/` and
click the reload icon on the extension.

### 4. Add an API key (optional, recommended)

Without a key GroupMail still sorts everything it recognises; emails it's
unsure of wait until you add one.

1. Get a key at [console.anthropic.com](https://console.anthropic.com/settings/keys)
   or [platform.openai.com](https://platform.openai.com/api-keys). API use
   is billed separately from a Claude or ChatGPT subscription.
2. Open GroupMail → the gear icon → **AI model**, pick a provider and
   model, and paste the key. It saves as you type.

### 5. Use it

- Sign in from the popup, choose **Unread** or **Whole inbox**, then either
  **Newest** with a number or **All** (no limit), and press **Sort now**.
  While it runs, the popup shows progress and the AI cost so far, and
  **Stop** ends the run. A run carries on from where it was if Chrome
  pauses the extension.
- Leave **Sort new mail automatically** on to sort new mail every 15
  minutes. Pick **Read and unread** (the default) to include emails you
  opened in the last 2 days, or **Unread only**.
- See what the AI has cost in Settings → **Usage**: a running total, a
  daily chart, and a breakdown you can filter by model and time range.
  The popup shows the total too. Costs are estimates from each model's
  published price; your Anthropic or OpenAI billing page has the exact amount.
- To fix a mistake, move the email to the right GroupMail label in Gmail.
- Upgrading from version 1? Settings → **Clean up** finds the old
  top-level labels so you can delete the ones you don't want.

## 🛠 Tech Stack

- Vanilla JavaScript (ES modules), no build step
- Chrome Extension Manifest V3 (`chrome.identity`, `chrome.storage`, `chrome.alarms`)
- Gmail API + Google People API
- Anthropic Messages API or OpenAI Chat Completions API (your choice)
- Tests: `node --test test/*.test.mjs` (Node 20+, no dependencies)

## 🔒 Data & privacy

- Full message bodies are never fetched. For emails sent to the AI, only
  the sender, subject, Gmail's preview and Gmail tab go to the provider you
  picked.
- What GroupMail learns (senders, the text model, your fixes) stays in
  `chrome.storage.local` on this computer. Settings → Learning can clear it.
- GroupMail only ever adds or removes its own `GroupMail/…` labels. The
  Settings page can also delete leftover version 1 labels, but only names
  you tick from v1's exact list, after you confirm.
- API keys live in `chrome.storage.sync` and are sent only to that
  provider.
- Intended for personal use: the OAuth consent screen stays in Testing
  mode, limited to accounts you add as test users.
