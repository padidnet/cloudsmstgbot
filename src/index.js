const TELEGRAM_API = "https://api.telegram.org";
const MAX_TELEGRAM_LENGTH = 4096;

const SENDER_KEYS = ["from", "sender", "phone", "number", "origin", "address"];
const BODY_KEYS = ["text", "message", "msg", "body", "content", "sms", "org_content"];

const APP_GUIDES = {
  get: {
    label: "GET (Query URL)",
    guide: (url) =>
      `GET (Query URL)\n\nSet Method: GET\nURL:\n${url}?from={sender}&text={message}\n\nSupported query keys:\n• Sender: from, sender, phone, number\n• Body: text, message, msg, body, content, sms`,
  },
  json: {
    label: "POST (JSON)",
    guide: (url) =>
      `POST (JSON)\n\nMethod: POST\nURL: ${url}\nHeader: Content-Type: application/json\nBody:\n{"from":"+15551234567","text":"Your SMS text"}\n\nSupported keys:\n• Sender: from, sender, phone, number\n• Body: text, message, msg, body, content, sms`,
  },
  form: {
    label: "POST (Form / Multipart)",
    guide: (url) =>
      `POST (Form / Multipart)\n\nMethod: POST\nURL: ${url}\nContent-Type: multipart/form-data or application/x-www-form-urlencoded\n\nFields:\n• from = sender number\n• text = message body\n(Also accepts sender/phone/number and message/msg/body/content/sms)`,
  },
  smsforwarder: {
    label: "SmsForwarder (Android)",
    guide: (url) =>
      `SmsForwarder (pppscn/SmsForwarder)\n\nChannel: Webhook\nMethod: POST (or GET)\nURL: ${url}\nWebhook params (JSON):\n{"from":"[from]","text":"[org_content]"}\n\nOr GET URL:\n${url}?from=[from]&text=[org_content]`,
  },
  macrodroid: {
    label: "MacroDroid / Tasker",
    guide: (url) =>
      `MacroDroid (HTTP Request)\n• Method: GET\n• URL: ${url}?from={sms_number}&text={sms_message}\n\nTasker (HTTP Request)\n• Method: POST\n• URL: ${url}\n• Headers: Content-Type: application/json\n• Body: {"from":"%SMSRF","text":"%SMSRB"}`,
  },
  shortcuts: {
    label: "iOS Shortcuts",
    guide: (url) =>
      `Apple Shortcuts (iOS Automation)\n\n1. Trigger: Message -> Sender / Message Contains\n2. Action: Get Contents of URL\n   • URL: ${url}\n   • Method: POST\n   • Request Body: JSON (or Form)\n   • Fields: from = Sender, text = Content`,
  },
};

const APP_KEYBOARD = [
  [
    { text: "GET (Query)", callback_data: "app:get" },
    { text: "POST (JSON)", callback_data: "app:json" },
  ],
  [
    { text: "POST (Form)", callback_data: "app:form" },
    { text: "SmsForwarder", callback_data: "app:smsforwarder" },
  ],
  [
    { text: "MacroDroid / Tasker", callback_data: "app:macrodroid" },
    { text: "iOS Shortcuts", callback_data: "app:shortcuts" },
  ],
];

/**
 * Pick the first non-empty string value matching any of the given keys (case-insensitive).
 */
function pickField(record, keys) {
  const lowered = Object.create(null);
  for (const [k, v] of Object.entries(record)) {
    lowered[k.toLowerCase()] = v;
  }

  for (const key of keys) {
    const val = lowered[key];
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
      const formatted = formatFields(record).trim();
      if (formatted) return formatted;
    } catch {
      return "";
    }
  }

  const raw = (await request.text()).trim();
  if (!raw) {
    // Allow POST requests whose parameters were placed in the URL query string
    return formatFields(Object.fromEntries(url.searchParams.entries())).trim();
  }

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
 * Call a Telegram Bot API method with a JSON payload.
 */
async function callTelegram(botToken, method, payload) {
  const res = await fetch(`${TELEGRAM_API}/bot${botToken}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    return { ok: false, status: res.status, error: errText || "Telegram API error" };
  }

  return { ok: true, status: 200 };
}

/**
 * Send a plain-text message via the Telegram Bot API.
 */
async function sendTelegramMessage(botToken, chatId, text, replyMarkup) {
  const payload = {
    chat_id: chatId,
    text: text.slice(0, MAX_TELEGRAM_LENGTH),
  };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  return callTelegram(botToken, "sendMessage", payload);
}

/**
 * Build the /start welcome text with the user's personal relay URL and quick examples.
 */
function buildWelcomeText(sendUrl) {
  return [
    "Your SMS forwarder URL:",
    sendUrl,
    "",
    "Quick examples:",
    `• GET: ${sendUrl}?from=+123&text=Hello`,
    '• POST JSON: {"from":"+123","text":"Hello"}',
    "• POST Form / Multipart: fields from & text",
    "",
    "Choose your app or request format below for exact setup instructions:",
  ].join("\n");
}

/**
 * Handle incoming Telegram webhook updates (/start, /help, and app guide callbacks).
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

  const baseUrl = (env.BASE_URL || url.origin).replace(/\/$/, "");

  const cb = update?.callback_query;
  if (cb?.id && cb.message?.chat?.id != null && typeof cb.data === "string") {
    const id = String(cb.message.chat.id);
    const sendUrl = `${baseUrl}/send/${id}`;
    const key = cb.data.startsWith("app:") ? cb.data.slice(4) : "";

    let nextText = null;
    let nextMarkup = null;

    if (cb.data === "menu") {
      nextText = buildWelcomeText(sendUrl);
      nextMarkup = { inline_keyboard: APP_KEYBOARD };
    } else if (APP_GUIDES[key]) {
      nextText = APP_GUIDES[key].guide(sendUrl);
      nextMarkup = {
        inline_keyboard: [
          ...APP_KEYBOARD,
          [{ text: "« Back to URL", callback_data: "menu" }],
        ],
      };
    }

    await callTelegram(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: cb.id });
    if (nextText) {
      await callTelegram(env.BOT_TOKEN, "editMessageText", {
        chat_id: id,
        message_id: cb.message.message_id,
        text: nextText.slice(0, MAX_TELEGRAM_LENGTH),
        reply_markup: nextMarkup,
      });
    }
    return Response.json({ ok: true });
  }

  const msg = update?.message;
  const text = typeof msg?.text === "string" ? msg.text.trim() : "";
  const chatId = msg?.chat?.id;

  if (chatId !== undefined && chatId !== null) {
    const isStart = text === "/start" || text.startsWith("/start ");
    const isHelp = text === "/help" || text.startsWith("/help ");

    if (isStart || isHelp) {
      const id = String(chatId);
      if (isStart) {
        await env.DB.prepare("INSERT OR IGNORE INTO users (telegram_id) VALUES (?)").bind(id).run();
      }
      await sendTelegramMessage(
        env.BOT_TOKEN,
        id,
        buildWelcomeText(`${baseUrl}/send/${id}`),
        { inline_keyboard: APP_KEYBOARD },
      );
    }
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
