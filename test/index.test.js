import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

function createMockDb() {
  const queries = [];
  const rows = new Set();

  return {
    queries,
    rows,
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async run() {
              queries.push({ sql, params });
              if (sql.startsWith("INSERT OR IGNORE INTO users")) {
                rows.add(String(params[0]));
              }
              return { success: true };
            },
          };
        },
      };
    },
  };
}

function createFetchMock(status = 200, responseBody = { ok: true }) {
  const calls = [];
  const mock = async (url, init) => {
    calls.push({
      url: String(url),
      method: init?.method,
      body: init?.body ? JSON.parse(init.body) : null,
    });
    return new Response(JSON.stringify(responseBody), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, mock };
}

test("GET / returns health text", async () => {
  const res = await worker.fetch(new Request("https://cloudsmstgbot.padid.net/"), {
    BOT_TOKEN: "test-token",
    DB: createMockDb(),
  });
  assert.equal(res.status, 200);
});

test("POST /webhook /start inserts user once with INSERT OR IGNORE and replies with URL", async () => {
  const db = createMockDb();
  const { calls, mock } = createFetchMock();
  const origFetch = globalThis.fetch;
  globalThis.fetch = mock;

  try {
    const req = new Request("https://cloudsmstgbot.padid.net/webhook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: {
          chat: { id: 8707881778 },
          text: "/start",
        },
      }),
    });

    const res = await worker.fetch(req, { BOT_TOKEN: "test-token", DB: db });
    assert.equal(res.status, 200);
    assert.equal(db.queries.length, 1);
    assert.match(db.queries[0].sql, /INSERT OR IGNORE INTO users/);
    assert.deepEqual(db.queries[0].params, ["8707881778"]);
    assert.ok(db.rows.has("8707881778"));

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.telegram.org/bottest-token/sendMessage");
    assert.equal(calls[0].body.chat_id, "8707881778");
    assert.match(calls[0].body.text, /https:\/\/cloudsmstgbot\.padid\.net\/send\/8707881778/);
    assert.ok(Array.isArray(calls[0].body.reply_markup?.inline_keyboard));
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("POST /webhook enforces WEBHOOK_SECRET when configured", async () => {
  const db = createMockDb();
  const req = new Request("https://cloudsmstgbot.padid.net/webhook", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ message: { chat: { id: 1 }, text: "/start" } }),
  });

  const denied = await worker.fetch(req, {
    BOT_TOKEN: "test-token",
    WEBHOOK_SECRET: "s3cr3t",
    DB: db,
  });
  assert.equal(denied.status, 401);
  assert.equal(db.queries.length, 0);
});

test("POST /webhook ignores non-/start messages without DB calls", async () => {
  const db = createMockDb();
  const { calls, mock } = createFetchMock();
  const origFetch = globalThis.fetch;
  globalThis.fetch = mock;

  try {
    const req = new Request("https://cloudsmstgbot.padid.net/webhook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: { chat: { id: 8707881778 }, text: "hello" } }),
    });
    const res = await worker.fetch(req, { BOT_TOKEN: "test-token", DB: db });
    assert.equal(res.status, 200);
    assert.equal(db.queries.length, 0);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("GET /send/:id relays query params without touching D1", async () => {
  const db = createMockDb();
  const { calls, mock } = createFetchMock();
  const origFetch = globalThis.fetch;
  globalThis.fetch = mock;

  try {
    const req = new Request(
      "https://cloudsmstgbot.padid.net/send/8707881778?from=%2B15551234&text=OTP+9988",
    );
    const res = await worker.fetch(req, { BOT_TOKEN: "test-token", DB: db });
    assert.equal(res.status, 200);
    assert.equal(db.queries.length, 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.chat_id, "8707881778");
    assert.equal(calls[0].body.text, "From: +15551234\nOTP 9988");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("POST /send/:id supports JSON, form-urlencoded, and plain text", async () => {
  const db = createMockDb();
  const { calls, mock } = createFetchMock();
  const origFetch = globalThis.fetch;
  globalThis.fetch = mock;

  try {
    const jsonRes = await worker.fetch(
      new Request("https://cloudsmstgbot.padid.net/send/8707881778", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sender: "Bank", message: "Code 1234" }),
      }),
      { BOT_TOKEN: "test-token", DB: db },
    );
    assert.equal(jsonRes.status, 200);

    const formRes = await worker.fetch(
      new Request("https://cloudsmstgbot.padid.net/send/8707881778", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "msg=Form+SMS",
      }),
      { BOT_TOKEN: "test-token", DB: db },
    );
    assert.equal(formRes.status, 200);

    const textRes = await worker.fetch(
      new Request("https://cloudsmstgbot.padid.net/send/8707881778", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "Raw SMS body",
      }),
      { BOT_TOKEN: "test-token", DB: db },
    );
    assert.equal(textRes.status, 200);

    assert.equal(db.queries.length, 0);
    assert.deepEqual(
      calls.map((c) => c.body.text),
      ["From: Bank\nCode 1234", "Form SMS", "Raw SMS body"],
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("POST /webhook /help and app callback_query serve per-app guides without touching D1", async () => {
  const db = createMockDb();
  const { calls, mock } = createFetchMock();
  const origFetch = globalThis.fetch;
  globalThis.fetch = mock;

  try {
    const helpRes = await worker.fetch(
      new Request("https://cloudsmstgbot.padid.net/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: { chat: { id: 8707881778 }, text: "/help" } }),
      }),
      { BOT_TOKEN: "test-token", DB: db },
    );
    assert.equal(helpRes.status, 200);
    assert.equal(db.queries.length, 0);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].body.reply_markup?.inline_keyboard?.length > 0);

    const cbRes = await worker.fetch(
      new Request("https://cloudsmstgbot.padid.net/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          callback_query: {
            id: "cb1",
            data: "app:smsforwarder",
            message: { message_id: 42, chat: { id: 8707881778 } },
          },
        }),
      }),
      { BOT_TOKEN: "test-token", DB: db },
    );
    assert.equal(cbRes.status, 200);
    assert.equal(db.queries.length, 0);
    assert.equal(calls.length, 3);
    assert.match(calls[1].url, /answerCallbackQuery$/);
    assert.match(calls[2].url, /editMessageText$/);
    assert.match(calls[2].body.text, /\[org_content\]/);
    assert.match(calls[2].body.text, /https:\/\/cloudsmstgbot\.padid\.net\/send\/8707881778/);

    const protoRes = await worker.fetch(
      new Request("https://cloudsmstgbot.padid.net/webhook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          callback_query: {
            id: "cb2",
            data: "app:toString",
            message: { message_id: 42, chat: { id: 8707881778 } },
          },
        }),
      }),
      { BOT_TOKEN: "test-token", DB: db },
    );
    assert.equal(protoRes.status, 200);
    assert.equal(calls.length, 4);
    assert.match(calls[3].url, /answerCallbackQuery$/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("POST /send/:id supports multipart, case-insensitive keys, and POST query fallback", async () => {
  const db = createMockDb();
  const { calls, mock } = createFetchMock();
  const origFetch = globalThis.fetch;
  globalThis.fetch = mock;

  try {
    const form = new FormData();
    form.set("Sender", "+15550001");
    form.set("org_content", "Multipart SMS");

    const multiRes = await worker.fetch(
      new Request("https://cloudsmstgbot.padid.net/send/8707881778", {
        method: "POST",
        body: form,
      }),
      { BOT_TOKEN: "test-token", DB: db },
    );
    assert.equal(multiRes.status, 200);

    const queryPostRes = await worker.fetch(
      new Request("https://cloudsmstgbot.padid.net/send/8707881778?text=PostQuery", {
        method: "POST",
      }),
      { BOT_TOKEN: "test-token", DB: db },
    );
    assert.equal(queryPostRes.status, 200);

    const emptyFormFallbackRes = await worker.fetch(
      new Request("https://cloudsmstgbot.padid.net/send/8707881778?text=FormQueryFallback", {
        method: "POST",
        body: new FormData(),
      }),
      { BOT_TOKEN: "test-token", DB: db },
    );
    assert.equal(emptyFormFallbackRes.status, 200);

    const emptyForm400Res = await worker.fetch(
      new Request("https://cloudsmstgbot.padid.net/send/8707881778", {
        method: "POST",
        body: new FormData(),
      }),
      { BOT_TOKEN: "test-token", DB: db },
    );
    assert.equal(emptyForm400Res.status, 400);

    const bracePlainTextRes = await worker.fetch(
      new Request("https://cloudsmstgbot.padid.net/send/8707881778", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "{not valid json",
      }),
      { BOT_TOKEN: "test-token", DB: db },
    );
    assert.equal(bracePlainTextRes.status, 200);

    assert.equal(db.queries.length, 0);
    assert.deepEqual(
      calls.map((c) => c.body.text),
      ["From: +15550001\nMultipart SMS", "PostQuery", "FormQueryFallback", "{not valid json"],
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("rejects invalid chat id and empty SMS payload", async () => {
  const env = { BOT_TOKEN: "test-token", DB: createMockDb() };

  const badId = await worker.fetch(
    new Request("https://cloudsmstgbot.padid.net/send/abc?text=hi"),
    env,
  );
  assert.equal(badId.status, 400);

  const emptyMsg = await worker.fetch(
    new Request("https://cloudsmstgbot.padid.net/send/8707881778"),
    env,
  );
  assert.equal(emptyMsg.status, 400);
});
