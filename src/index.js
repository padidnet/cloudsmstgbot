const TELEGRAM_API = "https://api.telegram.org";
const MAX_TELEGRAM_LENGTH = 4096;

const SENDER_KEYS = ["from", "sender", "phone", "number", "origin", "address"];
const BODY_KEYS = ["text", "message", "msg", "body", "content", "sms", "org_content"];

const APP_GUIDES = {
  get: {
    label: "GET (Query)",
    guide: (url) =>
      `GET (Query URL)\n\nSet Method: GET\nURL:\n${url}?from={sender}&text={message}\n\nSupported query keys:\n• Sender: from, sender, phone, number\n• Body: text, message, msg, body, content, sms`,
  },
  json: {
    label: "POST (JSON)",
    guide: (url) =>
      `POST (JSON)\n\nMethod: POST\nURL: ${url}\nHeader: Content-Type: application/json\nBody:\n{"from":"+15551234567","text":"Your SMS text"}\n\nSupported keys:\n• Sender: from, sender, phone, number\n• Body: text, message, msg, body, content, sms`,
  },
  form: {
    label: "POST (Form)",
    guide: (url) =>
      `POST (Form / Multipart)\n\nMethod: POST\nURL: ${url}\nContent-Type: multipart/form-data or application/x-www-form-urlencoded\n\nFields:\n• from = sender number\n• text = message body\n(Also accepts sender/phone/number and message/msg/body/content/sms)`,
  },
  smsforwarder: {
    label: "SmsForwarder",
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

const APP_KEYBOARD = Object.entries(APP_GUIDES).reduce((rows, [key, { label }], index) => {
  const button = { text: label, callback_data: `app:${key}` };
  if (index % 2 === 0) rows.push([button]);
  else rows[rows.length - 1].push(button);
  return rows;
}, []);

function pickField(record, keys) {
  const lowered = Object.create(null);
  for (const [key, value] of Object.entries(record)) {
    lowered[key.toLowerCase()] = value;
  }

  for (const key of keys) {
    const rawValue = lowered[key];
    if (rawValue !== undefined && rawValue !== null) {
      const trimmed = String(rawValue).trim();
      if (trimmed) return trimmed;
    }
  }
  return "";
}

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

// Returns null on syntax errors so plain-text SMS starting with "{" can fall back to raw text.
function formatJsonText(rawText) {
  try {
    const payload = JSON.parse(rawText);
    if (typeof payload === "string") return payload.trim();
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      return formatFields(payload);
    }
    return "";
  } catch {
    return null;
  }
}

async function extractSmsText(request, url) {
  if (request.method === "GET") {
    return formatFields(Object.fromEntries(url.searchParams));
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();

  if (contentType.includes("application/json")) {
    return formatJsonText(await request.text()) ?? "";
  }

  if (
    contentType.includes("application/x-www-form-urlencoded") ||
    contentType.includes("multipart/form-data")
  ) {
    try {
      const form = await request.formData();
      const fields = Object.fromEntries(
        [...form.entries()].filter(([, value]) => typeof value === "string"),
      );
      return formatFields(fields) || formatFields(Object.fromEntries(url.searchParams));
    } catch {
      return "";
    }
  }

  const rawText = (await request.text()).trim();
  if (!rawText) {
    return formatFields(Object.fromEntries(url.searchParams));
  }

  if (rawText.startsWith("{")) {
    const formatted = formatJsonText(rawText);
    if (formatted !== null) return formatted;
  }

  return rawText;
}

async function callTelegram(botToken, method, payload) {
  const body =
    typeof payload.text === "string"
      ? { ...payload, text: payload.text.slice(0, MAX_TELEGRAM_LENGTH) }
      : payload;

  return fetch(`${TELEGRAM_API}/bot${botToken}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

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

  const callback = update?.callback_query;
  if (callback?.id && callback.message?.chat?.id != null && typeof callback.data === "string") {
    const chatId = String(callback.message.chat.id);
    const sendUrl = `${baseUrl}/send/${chatId}`;
    const appKey = callback.data.startsWith("app:") ? callback.data.slice(4) : "";

    let nextText = null;
    let nextMarkup = null;

    if (callback.data === "menu") {
      nextText = buildWelcomeText(sendUrl);
      nextMarkup = { inline_keyboard: APP_KEYBOARD };
    } else if (APP_GUIDES[appKey]) {
      nextText = APP_GUIDES[appKey].guide(sendUrl);
      nextMarkup = {
        inline_keyboard: [
          ...APP_KEYBOARD,
          [{ text: "« Back to URL", callback_data: "menu" }],
        ],
      };
    }

    await callTelegram(env.BOT_TOKEN, "answerCallbackQuery", { callback_query_id: callback.id });
    if (nextText) {
      await callTelegram(env.BOT_TOKEN, "editMessageText", {
        chat_id: chatId,
        message_id: callback.message.message_id,
        text: nextText,
        reply_markup: nextMarkup,
      });
    }
    return Response.json({ ok: true });
  }

  const message = update?.message;
  const text = typeof message?.text === "string" ? message.text.trim() : "";

  if (message?.chat?.id != null) {
    const isStart = text === "/start" || text.startsWith("/start ");
    const isHelp = text === "/help" || text.startsWith("/help ");

    if (isStart || isHelp) {
      const chatId = String(message.chat.id);
      if (isStart) {
        await env.DB.prepare("INSERT OR IGNORE INTO users (telegram_id) VALUES (?)")
          .bind(chatId)
          .run();
      }
      await callTelegram(env.BOT_TOKEN, "sendMessage", {
        chat_id: chatId,
        text: buildWelcomeText(`${baseUrl}/send/${chatId}`),
        reply_markup: { inline_keyboard: APP_KEYBOARD },
      });
    }
  }

  return Response.json({ ok: true });
}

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

  const telegramResponse = await callTelegram(env.BOT_TOKEN, "sendMessage", {
    chat_id: chatId,
    text,
  });
  if (!telegramResponse.ok) {
    return Response.json(
      { ok: false, error: "Failed to deliver message to Telegram" },
      { status: telegramResponse.status >= 400 && telegramResponse.status < 500 ? telegramResponse.status : 502 },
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
