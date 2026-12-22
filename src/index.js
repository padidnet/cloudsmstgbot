const TELEGRAM_API = "https://api.telegram.org";
const MAX_TELEGRAM_LENGTH = 4096;

const SENDER_KEYS = ["from", "sender", "phone", "number"];
const BODY_KEYS = ["text", "message", "msg", "body", "content", "sms"];

/**
 * Pick the first non-empty string value matching any of the given keys.
 */
function pickField(record, keys) {
  for (const key of keys) {
    const val = record[key];
    if (val !== undefined && val !== null) {
      const str = String(val).trim();
      if (str) return str;
    }
  }
  return "";
}

/**
 * Format key-value fields into a readable plain-text SMS notification.
 */
function formatFields(record) {
  const sender = pickField(record, SENDER_KEYS);
  const body = pickField(record, BODY_KEYS);

  if (body) {
    return sender ? `From: ${sender}\n${body}` : body;
  }

  return Object.entries(record)
    .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== "")
    .map(([key, value]) => `${key}: ${String(value).trim()}`)
    .join("\n");
}

/**
 * Extract SMS text from GET query parameters or POST body (JSON, form, or plain text).
 */
async function extractSmsText(request, url) {
  if (request.method === "GET") {
    return formatFields(Object.fromEntries(url.searchParams.entries())).trim();
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();

  if (contentType.includes("application/json")) {
    let data;
    try {
      data = await request.json();
    } catch {
      return "";
    }
    if (typeof data === "string") return data.trim();
    if (data && typeof data === "object" && !Array.isArray(data)) {
      return formatFields(data).trim();
    }
    return "";
  }

  if (
    contentType.includes("application/x-www-form-urlencoded") ||
    contentType.includes("multipart/form-data")
  ) {
    try {
      const form = await request.formData();
      const record = {};
      for (const [key, value] of form.entries()) {
        if (typeof value === "string") record[key] = value;
      }
      return formatFields(record).trim();
    } catch {
      return "";
    }
  }

  const raw = (await request.text()).trim();
  if (!raw) return "";

  // Support forwarders sending JSON without a JSON Content-Type header
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const formatted = formatFields(parsed).trim();
        if (formatted) return formatted;
      }
    } catch {
      // Fall back to raw text
    }
  }

  return raw;
}

/**
 * Send a plain-text message via the Telegram Bot API.
 */
async function sendTelegramMessage(botToken, chatId, text) {
  const res = await fetch(`${TELEGRAM_API}/bot${botToken}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: text.slice(0, MAX_TELEGRAM_LENGTH),
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    return { ok: false, status: res.status, error: errText || "Telegram API error" };
  }

  return { ok: true, status: 200 };
}

/**
 * Handle incoming Telegram webhook updates.
 */
async function handleWebhook(request, env, url) {
  if (env.WEBHOOK_SECRET) {
    const token = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (token !== env.WEBHOOK_SECRET) {
      return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }
  }

  let update;
  try {
    update = await request.json();
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON" }, { status: 400 });
  }

  const msg = update?.message;
  const text = typeof msg?.text === "string" ? msg.text.trim() : "";
  const chatId = msg?.chat?.id;

  if (chatId !== undefined && chatId !== null && (text === "/start" || text.startsWith("/start "))) {
    const id = String(chatId);
    await env.DB.prepare("INSERT OR IGNORE INTO users (telegram_id) VALUES (?)").bind(id).run();

    const baseUrl = (env.BASE_URL || url.origin).replace(/\/$/, "");
    const sendUrl = `${baseUrl}/send/${id}`;

    await sendTelegramMessage(
      env.BOT_TOKEN,
      id,
      `Your SMS forwarder URL:\n${sendUrl}\n\nSend GET or POST requests with your SMS content (e.g. ?text=Hello or JSON {"from":"+123","text":"Hello"}).`,
    );
  }

  return Response.json({ ok: true });
}

/**
 * Relay an incoming GET/POST SMS payload directly to Telegram without storing it.
 */
async function handleSend(request, env, url, chatId) {
  if (!/^-?\d+$/.test(chatId)) {
    return Response.json({ ok: false, error: "Invalid chat id" }, { status: 400 });
  }

  if (request.method !== "GET" && request.method !== "POST") {
    return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
  }

  const text = await extractSmsText(request, url);
  if (!text) {
    return Response.json({ ok: false, error: "Missing message text" }, { status: 400 });
  }

  const result = await sendTelegramMessage(env.BOT_TOKEN, chatId, text);
  if (!result.ok) {
    return Response.json(
      { ok: false, error: "Failed to deliver message to Telegram" },
      { status: result.status >= 400 && result.status < 500 ? result.status : 502 },
    );
  }

  return Response.json({ ok: true });
}

export default {
  async fetch(request, env) {
    if (!env.BOT_TOKEN) {
      return Response.json({ ok: false, error: "BOT_TOKEN is not configured" }, { status: 500 });
    }

    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("CloudSMS Telegram Relay", { status: 200 });
    }

    if (request.method === "POST" && url.pathname === "/webhook") {
      return handleWebhook(request, env, url);
    }

    if (url.pathname.startsWith("/send/")) {
      const chatId = url.pathname.slice("/send/".length).replace(/\/$/, "");
      return handleSend(request, env, url, chatId);
    }

    return Response.json({ ok: false, error: "Not found" }, { status: 404 });
  },
};
