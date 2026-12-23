# cloudsmstgbot

Minimal Cloudflare Worker + D1 Telegram bot that gives each user a personal webhook URL (`/send/<telegram_id>`) to forward SMS messages via `GET` or `POST` without storing message content.

## How it works

1. User sends `/start` to the bot.
2. Worker runs `INSERT OR IGNORE INTO users (telegram_id) VALUES (?)` on the `cloudsms` D1 database and replies with `https://<host>/send/<telegram_id>`.
3. SMS forwarder apps send `GET` or `POST` requests to that URL; the Worker relays the text straight to Telegram `sendMessage` with zero DB reads/writes and zero message storage.

## Setup

1. Create the D1 database and put its `database_id` into `wrangler.toml`:

   ```bash
   npx wrangler d1 create cloudsms
   ```

2. Initialize the schema:

   ```bash
   npm run db:init:remote
   ```

3. Set the bot token as a Worker secret (never commit it):

   ```bash
   npx wrangler secret put BOT_TOKEN
   ```

   Optional secrets/vars:
   - `WEBHOOK_SECRET`: secret token verified against `X-Telegram-Bot-Api-Secret-Token` on `/webhook`.
   - `BASE_URL`: override the URL origin returned by `/start` (defaults to the incoming request origin, e.g. `https://cloudsmstgbot.padid.net`).

4. Deploy and register the Telegram webhook:

   ```bash
   npm run deploy
   curl -X POST "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" \
     -H "Content-Type: application/json" \
     -d '{"url":"https://cloudsmstgbot.padid.net/webhook"}'
   ```

## Sending SMS (per-application setup)

Users also get interactive per-app buttons directly inside Telegram on `/start` and `/help`.

### Accepted fields (case-insensitive)

- **Sender**: `from`, `sender`, `phone`, `number`, `origin`, `address`
- **Message body**: `text`, `message`, `msg`, `body`, `content`, `sms`, `org_content`
- If other keys are sent, all non-empty fields are forwarded as `key: value` lines.

### App & format examples

Replace `8707881778` with your Telegram ID from `/start`.

- **GET (Query URL)**:
  ```
  https://cloudsmstgbot.padid.net/send/8707881778?from=%2B15551234567&text=Your+code+is+1234
  ```
- **POST JSON** (`Content-Type: application/json`):
  ```json
  { "from": "+15551234567", "text": "Your code is 1234" }
  ```
- **POST Form / Multipart** (`application/x-www-form-urlencoded` or `multipart/form-data`):
  Fields `from` and `text` (or `sender`/`message`/`msg`/`body`).
- **SmsForwarder (`pppscn/SmsForwarder`)**:
  Webhook channel → `POST` JSON `{"from":"[from]","text":"[org_content]"}` or `GET` `?from=[from]&text=[org_content]`.
- **MacroDroid (HTTP Request)**:
  `GET` `https://cloudsmstgbot.padid.net/send/8707881778?from={sms_number}&text={sms_message}`.
- **Tasker (HTTP Request)**:
  `POST` JSON `{"from":"%SMSRF","text":"%SMSRB"}` or `GET` `?from=%SMSRF&text=%SMSRB`.
- **Apple Shortcuts (iOS)**:
  Get Contents of URL → `POST`, Request Body `JSON` (or `Form`), with `from` = Sender and `text` = Content.

## Local development

```bash
cp .dev.vars.example .dev.vars
# Put your BOT_TOKEN in .dev.vars
npm run db:init:local
npm run dev
```

Run tests:

```bash
npm test
```
