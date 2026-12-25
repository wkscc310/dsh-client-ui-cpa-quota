// Smoke test: load the client bundle factory with stubbed window/document,
// drive the full logic — config merge, provider directory join, CPA
// fingerprint discovery, codex/antigravity quota probes, aggregation, the
// settings-card slot registration, and the collapsible settings card itself
// (render harness with two-pass hooks) — against a fake DOM + fetch layer.
import { readFileSync } from "node:fs";

const pluginUrl = new URL("../lib/client.js", import.meta.url);

// --- minimal DOM stubs ---
function makeEl(tag) {
  const node = {
    tagName: tag.toUpperCase(),
    children: [],
    attributes: {},
    style: {},
    dataset: {},
    listeners: new Map(),
    className: "",
    textContent: "",
    get firstChild() { return this.children[0] ?? null; },
    get firstElementChild() { return this.children.find((c) => typeof c === "object") ?? null; },
    get parentNode() { return this.parent ?? null; },
    contains(node) { return node === this || this.children.some((c) => c.contains?.(node)); },
    get nextElementSibling() { if (!this.parent) return null; const i = this.parent.children.indexOf(this); return i >= 0 && i + 1 < this.parent.children.length ? this.parent.children[i + 1] : null; },
    get previousElementChild() { if (!this.parent) return null; const i = this.parent.children.indexOf(this); const prev = this.parent.children[i - 1]; return prev && typeof prev === "object" ? prev : null; },
    appendChild(c) { this.children.push(c); c.parent = this; return c; },
    insertBefore(c) { this.children.unshift(c); c.parent = this; return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); },
    replaceChildren(...next) { this.children = [...next]; for (const c of next) c.parent = this; },
    remove() { if (this.parent) this.parent.removeChild(this); },
    addEventListener(type, listener) {
      const list = this.listeners.get(type) ?? [];
      list.push(listener);
      this.listeners.set(type, list);
    },
    click() { this.dispatchEvent({ type: "click" }); },
    scrollIntoView() {},
    removeEventListener(type, listener) {
      this.listeners.set(type, (this.listeners.get(type) ?? []).filter((l) => l !== listener));
    },
    dispatchEvent(event) {
      for (const listener of this.listeners.get(event.type) ?? []) listener(event);
      return true;
    },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return this.attributes[k] ?? null; },
    querySelector(sel) {
      if (sel.includes(".cpa-q-arc")) {
        for (const child of this.children) {
          if (child.getAttribute && child.getAttribute("class") === "cpa-q-arc") return child;
          if (child.querySelector) {
            const nested = child.querySelector(sel);
            if (nested) return nested;
          }
        }
        return null;
      }
      if (sel === "[data-model-id]") {
        for (const child of this.children) {
          if (child.getAttribute && child.getAttribute("data-model-id") !== null) return child;
          if (child.querySelector) {
            const nested = child.querySelector(sel);
            if (nested) return nested;
          }
        }
        return null;
      }
      return null;
    },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 100, top: 100, right: 108, bottom: 108, width: 8, height: 8 }; },
  };
  Object.defineProperty(node, "textContent", {
    get() { return this._textContent ?? ""; },
    set(value) {
      this._textContent = String(value ?? "");
      if (this._textContent === "") this.children = [];
    },
  });
  return node;
}
const head = makeEl("head");
const body = makeEl("body");
const documentStub = {
  head,
  body,
  documentElement: makeEl("html"),
  createElement: (tag) => makeEl(tag),
  createElementNS: (ns, tag) => makeEl(tag),
  querySelector: () => null,
  querySelectorAll: () => [],
};
const realSetTimeout = setTimeout;
const windowStub = {
  localStorage: { store: new Map(), getItem(k) { return this.store.get(k) ?? null; }, setItem(k, v) { this.store.set(k, v); }, removeItem(k) { this.store.delete(k); } },
  setTimeout: (...a) => realSetTimeout(...a),
  clearTimeout, setInterval: () => 1, clearInterval: () => {},
  requestAnimationFrame: (fn) => realSetTimeout(fn, 0),
  cancelAnimationFrame: clearTimeout,
  windowListeners: new Map(),
  addEventListener(type, fn) { const list = this.windowListeners.get(type) ?? []; list.push(fn); this.windowListeners.set(type, list); },
  removeEventListener(type, fn) { this.windowListeners.set(type, (this.windowListeners.get(type) ?? []).filter((f) => f !== fn)); },
  dispatchEvent: () => true, CustomEvent: class { constructor(type) { this.type = type; } },
  innerWidth: 1280, innerHeight: 800,
};
globalThis.window = windowStub;
globalThis.document = documentStub;
globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => "{}" });
Object.defineProperty(globalThis, "navigator", { value: { language: "zh-CN" }, configurable: true });
globalThis.atob = (s) => Buffer.from(s, "base64").toString("utf8");
const observers = [];
globalThis.MutationObserver = class {
  constructor(callback) { this.callback = callback; observers.push(this); }
  observe() {}
  disconnect() {}
  trigger(records = []) { this.callback(records); }
};

// --- React stub with a real enough hook runtime to render the settings card ---
// Function components are invoked one level deep by createElement. Hook cells
// persist across renders, keyed by component name + invocation order (the card
// tree is deterministic, so call order is a stable identity). This is what
// lets the smoke test assert the collapsible card's output, the panel node
// memoization, and the save/commit flow.
let hookScope = null;
let invocationCounter = 0;
let rerenderQueued = false;
const hookStore = new Map();
const memoTrace = [];
function invokeComponent(tag, props) {
  const key = `${tag.name}#${invocationCounter++}`;
  let store = hookStore.get(key);
  if (store === undefined) {
    store = { key, states: [], reducers: [], effects: [], refs: [], memos: [] };
    hookStore.set(key, store);
  }
  store.cursor = 0;
  const previous = hookScope;
  hookScope = store;
  const tree = tag(props ?? {});
  hookScope = previous;
  return { tag, props, children: [tree] };
}
function hookCell(kind) {
  if (hookScope === null) throw new Error("hook used outside a component render");
  const index = hookScope.cursor ?? 0;
  hookScope.cursor = index + 1;
  const list = hookScope[kind];
  if (list[index] === undefined) list[index] = {};
  return list[index];
}
const reactStub = {
  createElement(tag, props, ...children) {
    if (typeof tag === "function") return invokeComponent(tag, props);
    return { tag, props, children };
  },
  useReducer(reducer, initial) {
    const cell = hookCell("reducers");
    if (cell.value === undefined) cell.value = typeof initial === "function" ? initial() : initial;
    return [cell.value, () => { cell.value = reducer(cell.value); rerenderQueued = true; }];
  },
  useState(initial) {
    const cell = hookCell("states");
    if (cell.value === undefined) cell.value = typeof initial === "function" ? initial() : initial;
    return [cell.value, (value) => {
      cell.value = typeof value === "function" ? value(cell.value) : value;
      rerenderQueued = true;
    }];
  },
  useEffect(fn, deps) {
    const cell = hookCell("effects");
    const changed = cell.deps === undefined || deps === undefined || deps.length !== cell.deps.length || deps.some((d, i) => d !== cell.deps[i]);
    if (!changed) return;
    cell.deps = deps;
    if (cell.cleanup !== undefined) cell.cleanup();
    cell.cleanup = fn();
  },
  useRef(value) {
    const cell = hookCell("refs");
    if (cell.ref === undefined) cell.ref = { current: value };
    return cell.ref;
  },
  useMemo(fn, deps) {
    const cell = hookCell("memos");
    const changed = cell.deps === undefined || deps.length !== cell.deps.length || deps.some((d, i) => d !== cell.deps[i]);
    if (changed) {
      cell.deps = deps;
      cell.value = fn();
    }
    memoTrace.push({ key: hookScope.key, value: cell.value });
    return cell.value;
  },
};
/** Render a component to a tree, flushing scheduled re-renders and effects. */
function renderComponent(component, props = {}) {
  memoTrace.length = 0;
  let tree = null;
  for (let pass = 0; pass < 8; pass += 1) {
    invocationCounter = 0;
    rerenderQueued = false;
    tree = invokeComponent(component, props);
    if (!rerenderQueued) break;
  }
  return tree;
}
function findInTree(tree, predicate, hits = []) {
  if (tree === null || tree === undefined || typeof tree !== "object") return hits;
  if (predicate(tree)) hits.push(tree);
  for (const child of tree.children ?? []) findInTree(child, predicate, hits);
  return hits;
}

const hasLabel = (n, text) => Array.isArray(n.children) && n.children.some((c) => typeof c === "string" && c.includes(text));

let captured;
windowStub.__ModuleLoader__ = { load: (entry) => { captured = entry; } };
globalThis.__requirer = (spec) => {
  if (spec === "react") return reactStub;
  throw new Error(`unexpected require ${spec}`);
};
// Execute the bundle with our require interception.
{
  const src = readFileSync(pluginUrl, "utf8");
  const fn = new Function("require", src + "\n;window.__capturedRequire = require;");
  fn(globalThis.__requirer);
}
if (!captured || captured.id !== "dsh-client-ui-cpa-quota") throw new Error("loader entry not captured");
const mod = captured.factory(globalThis.__requirer);
if (typeof mod.apply !== "function") throw new Error("apply not exported");

// --- fake provider directory: 3 providers ---
//   openai    → CPA instance, configured with a key
//   cpagw     → CPA instance, discovered keyless (fingerprint 401)
//   deepseek  → non-CPA (fingerprint 404) → no dot
const PROVIDERS = {
  openai: { baseURL: "https://cpa-fixture.example.test/v1", models: [
    { id: "gemini-3.7-flash-high", name: "gemini-3.7-flash-high" },
    { id: "gpt-5.5", name: "gpt-5.5" },
    { id: "super-model-x", name: "super-model-x" },
    { id: "claude-opus-4-6", name: "claude-opus-4-6" },
  ] },
  neutral: { baseURL: "https://cpa-fixture.example.test/v1", models: [{ id: "another-model-y", name: "another-model-y" }] },
  cpagw: { baseURL: "https://other-cpa.example/v1", models: [{ id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" }] },
  "deepseek-official": { baseURL: "https://api.deepseek.example/v1", models: [{ id: "DeepSeek-V4-Flash", name: "DeepSeek V4 Flash" }] },
  flake: { baseURL: "https://flake.example/v1", models: [{ id: "flake-model", name: "flake-model" }] },
  "cpa-off": { baseURL: "https://cpa-off.example/v1", models: [{ id: "off-model", name: "off-model" }] },
};

// Which bases have CPA's usage-statistics toggle ON (the cpa-off instance
// ships with it off so the one-click enable button can be exercised).
function statsOnFor(u) {
  return !u.includes("cpa-off.example");
}
const putUsageCalls = [];

const authFiles = {
  files: [
    {
      // BUG 2 regression: no id_token at all — the id lives in tokens.account_id.
      auth_index: "idx-1", name: "codex-acc", provider: "codex", status: "available",
      tokens: { account_id: "acct-1" },
    },
    {
      // BUG 2 regression: no usable id anywhere — the probe must still run,
      // just without the Chatgpt-Account-Id header.
      auth_index: "idx-8", name: "codex-bare", provider: "codex", status: "available",
    },
    {
      auth_index: "idx-2", name: "ag-acc", provider: "antigravity", status: "available",
      project_id: "proj-2",
    },
    {
      auth_index: "idx-7", name: "ag-second", provider: "antigravity", status: "available",
      project_id: "proj-2",
    },
    {
      auth_index: "idx-3", name: "claude-acc", provider: "claude", status: "available",
    },
    {
      auth_index: "idx-4", name: "kimi-acc", provider: "kimi", status: "available",
    },
    {
      auth_index: "idx-5", name: "xai-acc", provider: "xai", status: "available",
    },
    {
      auth_index: "idx-6", name: "xai-paid-acc", provider: "xai", status: "available",
    },
    {
      // OpenAI-compatible account: no models entry in the registry (older CPA)
      // → falls back to family heuristics with the unknown-family hint.
      auth_index: "idx-9", name: "compat-acc", provider: "openai-compatibility", status: "available",
    },
  ],
};

// Per-account served models (CPA's routing registry), keyed by auth name —
// what GET /v0/management/auth-files/models?name=… returns per account.
const accountModels = {
  "codex-acc": ["gpt-5.5"],
  "codex-bare": ["gpt-5.5-mini"],
  "ag-acc": ["gemini-3.7-flash-high", "claude-opus-4-6"],
  "ag-second": ["gemini-3.7-flash-high"],
  "claude-acc": ["claude-sonnet-4-6", "claude-opus-4-6"],
  "kimi-acc": ["kimi-k2"],
  "xai-acc": ["grok-4"],
  "xai-paid-acc": ["grok-4"],
};

// Usage-queue records: the ONLY per-request source carrying auth_index +
// model + timestamp (the ledger's raw input). codex-acc used gpt-5.5 one
// minute ago (→ in use for the current refresh cycle), ag-acc served gemini
// 30 hours ago (→ outside the window, falls back to the registry tier).
// Timestamps are FIXED at module load — real CPA records carry the original
// request time, so replay must produce identical fingerprints for the
// ledger's dedupe.
const usageQueueAt = Date.now();
function usageQueueFixture() {
  return [
    { timestamp: new Date(usageQueueAt - 60 * 1000).toISOString(), auth_index: "idx-1", model: "gpt-5.5", failed: false, tokens: { total_tokens: 1234 } },
    { timestamp: new Date(usageQueueAt - 30 * 3600000).toISOString(), auth_index: "idx-2", model: "gemini-3.7-flash-high", failed: false, tokens: { total_tokens: 5000 } },
  ];
}
const apiCalls = [];
const mainFetch = async (url, init = {}) => {
  const u = String(url);
  apiCalls.push({ url: u, init });
  if (u.endsWith("/v0/management/auth-files")) {
    return { ok: true, status: 200, text: async () => JSON.stringify(authFiles) };
  }
  if (u.includes("/v0/management/usage-queue")) {
    return { ok: true, status: 200, text: async () => JSON.stringify(usageQueueFixture()) };
  }
  if (u.includes("/v0/management/auth-files/models")) {
    const name = new URL(u).searchParams.get("name");
    const list = accountModels[name];
    if (!list) return { ok: false, status: 404, text: async () => "not found" };
    return { ok: true, status: 200, text: async () => JSON.stringify({ models: list.map((id) => ({ id })) }) };
  }
  if (u.endsWith("/v0/management/usage-statistics-enabled")) {
    // BUG 1 regression fixture: a base whose probe fails transiently must not
    // be cached as unreachable for an hour.
    if (u.includes("flake.example")) throw new Error("network down");
    // PUT writes {"value": bool} (recorded for assertions).
    if (init.method === "PUT") {
      putUsageCalls.push({ url: u, body: JSON.parse(init.body ?? "{}") });
      return { ok: true, status: 200, text: async () => JSON.stringify({ "usage-statistics-enabled": true }) };
    }
    // Authenticated reads report CPA's kebab-case toggle field; PUT writes
    // {"value": bool} (recorded for assertions).
    if (init.headers && init.headers.Authorization) {
      if (init.method === "PUT") {
        putUsageCalls.push({ url: u, body: JSON.parse(init.body) });
        return { ok: true, status: 200, text: async () => JSON.stringify({ "usage-statistics-enabled": putUsageCalls.at(-1).body.value }) };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ "usage-statistics-enabled": statsOnFor(u) }) };
    }
    if (u.includes("cpa-off.example")) {
      return { ok: false, status: 401, text: async () => '{"error":"management key required"}' };
    }
    if (u.includes("other-cpa.example")) {
      return { ok: false, status: 401, text: async () => JSON.stringify({ error: "invalid management key" }) };
    }
    if (u.includes("cpa-fixture.example.test") || u.includes("cpa-012.example")) {
      return { ok: false, status: 401, text: async () => JSON.stringify({ error: "management key required" }) };
    }
    return { ok: false, status: 404, text: async () => "not found" };
  }
  if (u.endsWith("/v0/management/api-call")) {
    const body = JSON.parse(init.body);
    if (body.url.includes("wham/usage")) {
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({
          status_code: 200,
          body: JSON.stringify({
            plan_type: "plus",
            rate_limit: {
              allowed: true,
              primary_window: { used_percent: 42.5, limit_window_seconds: 18000, reset_after_seconds: 3600 },
              secondary_window: { used_percent: 81.2, limit_window_seconds: 604800, reset_after_seconds: 200000 },
            },
          }),
        }),
      };
    }
    if (body.url.includes("loadCodeAssist")) {
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({
          status_code: 200,
          body: JSON.stringify({
            currentTier: { id: "free-tier", name: "Free" },
            paidTier: { id: "g1-pro-tier", name: "Google One Pro" },
            cloudaicompanionProject: "proj-2",
          }),
        }),
      };
    }
    if (body.url.includes("fetchAvailableModels")) {
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({
          status_code: 200,
          body: JSON.stringify({
            models: [
              { modelId: "gemini-3.7-flash-high", displayName: "Gemini 3.7 Flash High", quotaInfo: { remainingFraction: 0.35, resetTime: "2026-08-17T02:00:00Z" } },
              { modelId: "claude-sonnet-4-6", displayName: "Claude Sonnet 4.6", quotaInfo: { remainingFraction: 0.5, resetTime: "2026-08-17T02:00:00Z" } },
            ],
          }),
        }),
      };
    }
    if (body.url.includes("retrieveUserQuotaSummary")) {
      // Mirror the live backend: cloudcode-pa serves both groups while the
      // daily/sandbox hosts only expose Claude/GPT.
      const groups = [
        {
          displayName: "Claude and GPT models",
          description: "Models within this group: Claude Opus, GPT-OSS",
          buckets: [
            { bucketId: "gpt-5h", displayName: "Five Hour Limit Remaining", window: "5h", remainingFraction: 0.75, resetTime: "2026-08-17T08:00:00Z" },
            { bucketId: "gpt-weekly", displayName: "Weekly Limit Remaining", window: "weekly", remainingFraction: 0.75, resetTime: "2026-08-21T08:00:00Z" },
          ],
        },
      ];
      if (!body.url.includes("daily-cloudcode-pa") && body.auth_index !== "idx-7") {
        groups.unshift({
          displayName: "Gemini Models",
          description: "Models within this group: Gemini Flash, Gemini Pro",
          buckets: [
            { bucketId: "gemini-5h", displayName: "Five Hour Limit Remaining", window: "5h", remainingFraction: 0.6, resetTime: "2026-08-17T08:00:00Z" },
            { bucketId: "gemini-weekly", displayName: "Weekly Limit Remaining", window: "weekly", remainingFraction: 0.1, resetTime: "2026-08-21T08:00:00Z" },
          ],
        });
      }
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({ status_code: 200, body: JSON.stringify({ groups }) }),
      };
    }
    if (body.url.includes("retrieveUserQuota") && !body.url.includes("retrieveUserQuotaSummary")) {
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({
          status_code: 200,
          body: JSON.stringify({
            buckets: [
              { tokenType: "WTUS", modelId: "gemini-3.7-flash-high", remainingFraction: 0.8, resetTime: "2026-08-17T08:00:00Z" },
              { tokenType: "WTUS", modelId: "gemini-3.8-flash-tiered", remainingFraction: 0.85, resetTime: "2026-08-17T08:00:00Z" },
              { tokenType: "WTUS", modelId: "gemini-2.5-pro", remainingFraction: 0.95, resetTime: "2026-08-17T08:00:00Z" },
              { tokenType: "WTUS", modelId: "claude-opus-4-6-thinking", remainingFraction: 0.5, resetTime: "2026-08-17T08:00:00Z" },
            ],
          }),
        }),
      };
    }
    if (body.url.includes("api.anthropic.com/api/oauth/usage")) {
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({
          status_code: 200,
          body: JSON.stringify({
            five_hour: { utilization: 25, resets_at: "2026-08-17T08:00:00Z" },
            seven_day: { utilization: 43, resets_at: "2026-08-21T08:00:00Z" },
          }),
        }),
      };
    }
    if (body.url.includes("api.anthropic.com/api/oauth/profile")) {
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({
          status_code: 200,
          body: JSON.stringify({ account: { has_claude_pro: true } }),
        }),
      };
    }
    if (body.url.includes("api.kimi.com/coding/v1/usages")) {
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({
          status_code: 200,
          body: JSON.stringify({ limits: [{ name: "Weekly limit", used: 20, limit: 100, reset_in: 3600 }] }),
        }),
      };
    }
    if (body.url.includes("cli-chat-proxy.grok.com/v1/billing")) {
      if (body.auth_index === "idx-6") {
        return {
          ok: true, status: 200,
          text: async () => JSON.stringify({ status_code: 200, body: JSON.stringify({ config: {} }) }),
        };
      }
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({
          status_code: 200,
          body: JSON.stringify({
            config: {
              creditUsagePercent: 20,
              monthlyLimit: { val: 10000 },
              used: { val: 1000 },
              currentPeriod: { type: "weekly", end: "2026-08-21T08:00:00Z" },
            },
          }),
        }),
      };
    }
    if (body.url.includes("api.x.ai/v1/chat/completions")) {
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({ status_code: 200, body: JSON.stringify({ id: "health-ok" }) }),
      };
    }
    if (body.url.includes("api.x.ai/v1/me")) {
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({ status_code: 200, body: JSON.stringify({ user_id: "xai-user" }) }),
      };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ status_code: 404, body: "nope" }) };
  }
  throw new Error(`unexpected fetch ${u}`);
};
globalThis.fetch = mainFetch;

const registeredSlots = [];
const disposers = [];
const yamlConfig = {
  instances: [
    { baseURL: "https://cpa-fixture.example.test/v1/", managementKey: "test-key" },
    { baseURL: "https://api.deepseek.example/v1", managementKey: "not-a-cpa-key" },
  ],
  refreshMinutes: 5,
};
const ctx = {
  get: (name) => {
    if (name !== "connection") throw new Error(`unexpected service ${name}`);
    return {
      api: {
        llm: { providers: async () => ({ result: { ok: true, value: { providers: Object.entries(PROVIDERS).map(([id, cfg]) => ({
          provider: id === "deepseek-official" ? "deepseek-official" : id,
          settingsNs: id === "deepseek-official" ? "llm-deepseek" : "llm-pi-ai",
          settingsPath: id === "deepseek-official" ? [] : ["providers", id],
          active: true,
        })) } } }) },
        settings: { describe: async () => ({ result: { ok: true, value: { writable: true, namespaces: [
          { ns: "llm-pi-ai", value: { providers: {
            openai: PROVIDERS.openai,
            neutral: PROVIDERS.neutral,
            "cpa-off": PROVIDERS["cpa-off"],
            cpagw: PROVIDERS.cpagw,
            flake: PROVIDERS.flake,
          } }, user: {}, base: {} },
          { ns: "llm-deepseek", value: { baseURL: PROVIDERS["deepseek-official"].baseURL, models: PROVIDERS["deepseek-official"].models }, user: {}, base: {} },
        ] } } }) },
      },
    };
  },
  slots: { inject: (slot, cb) => { registeredSlots.push({ slot, cb }); cb(); }, register: (def, component) => { registeredSlots.push({ def, component }); } },
  effect: (fn) => { disposers.push(fn()); },
};
mod.apply(ctx, yamlConfig);
process.on("unhandledRejection", (e) => { console.error("UNHANDLED:", e); });
await new Promise((r) => setTimeout(r, 500));

// --- assertions: discovery + probes ---
const probeCalls = apiCalls.filter((c) => c.url.includes("usage-statistics-enabled"));
if (!probeCalls.some((c) => c.url === "https://other-cpa.example/v0/management/usage-statistics-enabled")) {
  throw new Error("keyless CPA probe URL wrong (expected /v1 stripped): " + JSON.stringify(probeCalls.map((c) => c.url)));
}
if (!probeCalls.some((c) => c.url.includes("api.deepseek.example"))) throw new Error("non-CPA baseURL not probed");
const authCall = apiCalls.find((c) => c.url.includes("/auth-files"));
if (!authCall) {
  console.log("DEBUG urls:", apiCalls.map((c) => c.url));
  console.log("DEBUG registeredSlots:", registeredSlots.map((r) => r.def?.name ?? r.slot));
  throw new Error("auth-files not fetched");
}
if (authCall.init.headers.Authorization !== "Bearer test-key") throw new Error("management key not sent");
const codexCall = apiCalls.find((c) => c.init && String(c.init.body).includes("wham/usage"));
if (!codexCall) throw new Error("codex usage probe missing");
// BUG 2: the account id must come from tokens.account_id…
const codexBody = JSON.parse(codexCall.init.body);
if (codexBody.header["Chatgpt-Account-Id"] !== "acct-1") throw new Error("tokens.account_id must feed the Chatgpt-Account-Id header: " + JSON.stringify(codexBody.header));
// …and an account with no usable id must still be probed, without the header.
const codexBareCall = apiCalls.filter((c) => c.init && String(c.init.body).includes("wham/usage") && JSON.parse(c.init.body).auth_index === "idx-8")[0];
if (!codexBareCall) throw new Error("id-less codex account was not probed");
if (JSON.parse(codexBareCall.init.body).header["Chatgpt-Account-Id"] !== undefined) throw new Error("id-less account must not send a Chatgpt-Account-Id header");
const agCall = apiCalls.find((c) => c.init && String(c.init.body).includes("retrieveUserQuotaSummary"));
if (!agCall) throw new Error("antigravity quota summary probe missing");
const agTierCall = apiCalls.find((c) => c.init && String(c.init.body).includes("loadCodeAssist"));
if (!agTierCall) throw new Error("antigravity subscription probe missing");
const agTierPayload = JSON.parse(agTierCall.init.body);
if (JSON.parse(agTierPayload.data).cloudaicompanionProject !== undefined) throw new Error("subscription probe must not send quota project id");
if (!String(agTierPayload.header?.["User-Agent"] ?? "").includes("antigravity/cli")) throw new Error("subscription probe must use the Antigravity client header");
if (!apiCalls.some((c) => c.init && String(c.init.body).includes("api.anthropic.com/api/oauth/usage"))) throw new Error("claude usage probe missing");
if (!apiCalls.some((c) => c.init && String(c.init.body).includes("api.kimi.com/coding/v1/usages"))) throw new Error("kimi usage probe missing");
if (!apiCalls.some((c) => c.init && String(c.init.body).includes("cli-chat-proxy.grok.com/v1/billing"))) throw new Error("xAI billing probe missing");
if (!apiCalls.some((c) => c.init && String(c.init.body).includes("api.x.ai/v1/chat/completions") && String(c.init.body).includes("grok-4.5"))) throw new Error("xAI paid health fallback missing");
// The keyless discovered instance must NOT have hit auth-files.
const badUrl = apiCalls.find((c) => c.url.includes("/v1/v0/"));
if (badUrl) throw new Error("management URL must not carry a /v1 prefix: " + badUrl.url);
if (apiCalls.some((c) => c.url.startsWith("https://other-cpa.example") && c.url.includes("auth-files"))) {
  throw new Error("keyless discovered instance should not call auth-files");
}
// Settings card registered on the plugins slot, keyed by the settings
// namespace the node half serves (current dsh dispatches cards by key).
const card = registeredSlots.find((r) => r.def && r.def.name === "settings.plugin.item");
if (!card || card.def.key !== "cpa-quota") throw new Error("settings card not registered with the cpa-quota namespace key");
// dsh 0.2 renamed the slot and dispatches tabs by id with a label resolver.
const tab = registeredSlots.find((r) => r.def && r.def.name === "settings.plugins.tab");
if (!tab || tab.def.id !== "cpa-quota") throw new Error("settings tab not registered with the cpa-quota id on the 0.2 slot");
if (typeof tab.def.label !== "function" || !/CliProxyAPI/i.test(tab.def.label())) throw new Error("0.2 settings tab must carry a resolvable label");
if (tab.component !== card.component) throw new Error("both slot generations must render the same card component");
const quotaSection = registeredSlots.find((r) => r.def?.name === "settings.section");
if (quotaSection?.def.id !== "cpa-quota" || quotaSection.def.label() !== tab.def.label()) throw new Error("missing standalone quota settings section");

// --- DOM pass with three triggers ---
function makeTrigger(labelText) {
  const labelSpan = makeEl("span");
  labelSpan.textContent = labelText;
  const chevron = makeEl("svg");
  const trigger = makeEl("button");
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.children.push(labelSpan, chevron);
  const container = makeEl("div");
  container.appendChild(trigger);
  return container;
}
// dsh 0.1.5+ renders an svg icon before the label span and carries the raw
// label in title (with " · effort" appended when an effort level is set).
function makeTrigger016(labelText, title) {
  const trigger = makeTrigger(labelText);
  const button = trigger.children[0];
  const icon = makeEl("svg");
  button.children.unshift(icon);
  button.setAttribute("title", title ?? labelText);
  return trigger;
}
// dsh 0.2.1-rc.1+ wraps the model label inside <span data-provider-id="..." data-model-id="...">
// providing an explicit catalog model id attribute directly on the DOM element.
function makeTrigger021rc1(modelId, labelText, title) {
  const innerSpan = makeEl("span");
  innerSpan.textContent = labelText ?? modelId;
  innerSpan.setAttribute("data-model-id", modelId);
  innerSpan.setAttribute("data-provider-id", "openai");
  const outerSpan = makeEl("span");
  outerSpan.children.push(innerSpan);
  const chevron = makeEl("svg");
  const icon = makeEl("svg");
  const trigger = makeEl("button");
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("title", title ?? (labelText ?? modelId));
  trigger.children.push(icon, outerSpan, chevron);
  const container = makeEl("div");
  container.appendChild(trigger);
  return container;
}
const geminiTrigger = makeTrigger021rc1("gemini-3.7-flash-high");
const gptTrigger = makeTrigger016("gpt-5.5", "gpt-5.5 · high");
const claudeTrigger = makeTrigger("Claude Sonnet 4.6");
const deepseekTrigger = makeTrigger("DeepSeek V4 Flash");
const superXTrigger = makeTrigger("super-model-x");
const anotherYTrigger = makeTrigger("another-model-y");
documentStub.querySelectorAll = () => [geminiTrigger.children[0], gptTrigger.children[0], claudeTrigger.children[0], deepseekTrigger.children[0], superXTrigger.children[0], anotherYTrigger.children[0]];
apiCalls.length = 0;
mod.apply(ctx, yamlConfig);
const disposeRingInstance = disposers.at(-1);
await new Promise((r) => setTimeout(r, 600));

function ringOf(container) {
  return container.children.find((c) => c.getAttribute && c.getAttribute("data-cpa-quota-ring") !== null) ?? null;
}
const geminiDot = ringOf(geminiTrigger);
const gptDot = ringOf(gptTrigger);
const claudeDot = ringOf(claudeTrigger);
if (!geminiDot) throw new Error("dot missing on CPA-backed configured model");
if (geminiDot.tagName !== "BUTTON" || geminiDot.getAttribute("type") !== "button" || !geminiDot.getAttribute("aria-label")) throw new Error("ring must be a named non-submit button");
if (!gptDot) throw new Error("dot missing on GPT model");
if (geminiDot.getAttribute("data-cpa-base") !== "cpa-fixture.example.test") throw new Error("gemini dot base wrong: " + geminiDot.getAttribute("data-cpa-base"));
if (geminiDot.getAttribute("data-cpa-level") !== "ok") throw new Error("gemini dot level wrong: " + geminiDot.getAttribute("data-cpa-level"));
if (!claudeDot) throw new Error("dot missing on discovered keyless CPA model");
if (claudeDot.getAttribute("data-cpa-base") !== "other-cpa.example") throw new Error("claude dot base wrong: " + claudeDot.getAttribute("data-cpa-base"));
if (claudeDot.getAttribute("data-cpa-level") !== "pending") throw new Error("keyless dot should be pending, got " + claudeDot.getAttribute("data-cpa-level"));
if (ringOf(deepseekTrigger) !== null) throw new Error("non-CPA model must not get a ring");
if (geminiDot.parent !== geminiTrigger) throw new Error("ring must live in the trigger's parent, not inside the button");
if (geminiTrigger.children[0].children.some((c) => c.getAttribute && c.getAttribute("data-cpa-quota-ring") !== null)) throw new Error("ring must not be inside the model button");
if (geminiTrigger.children.indexOf(geminiDot) !== 1) throw new Error("ring appended to parent expected");
if (!(Number.parseFloat(geminiDot.style.left) < 0)) throw new Error("ring hit target must stay left of the model button");
const geminiArc = geminiDot.querySelector(".cpa-q-arc");
if (!geminiArc || geminiArc.getAttribute("transform") !== "rotate(-90 7 7)") throw new Error("ring arc must start at 12 o'clock");
if (!(Number(geminiArc.getAttribute("stroke-dashoffset")) < 0)) throw new Error("ring depletion must advance clockwise from 12 o'clock");

// The Antigravity subscription response is independent of the quota summary;
// ensure the paid tier wins over currentTier and is rendered in the tooltip.
geminiDot.dispatchEvent({ type: "mouseenter" });
await new Promise((r) => setTimeout(r, 30));
const tip = documentStub.body.children.find((child) => child.getAttribute && child.getAttribute("data-cpa-quota-tip") !== null);
const treeText = (node) => `${node?.textContent ?? ""}${(node?.children ?? []).map(treeText).join("")}`;
if (!tip || !treeText(tip).includes("Pro")) throw new Error("Antigravity paid plan badge missing from tooltip: " + (tip ? treeText(tip) : "no tooltip"));
if (!tip || !treeText(tip).includes("ag-acc") || !treeText(tip).includes("ag-second")) throw new Error("multiple Antigravity accounts were not rendered in one tooltip: " + (tip ? treeText(tip) : "no tooltip"));
const geminiTooltipText = treeText(tip);
if (geminiTooltipText.indexOf("5小时窗口") < 0 || geminiTooltipText.indexOf("每周窗口") < 0 || geminiTooltipText.indexOf("5小时窗口") > geminiTooltipText.indexOf("每周窗口")) throw new Error("quota windows are not ordered 5-hour before weekly");
const injectedStyle = head.children.find((child) => child.dataset?.plugin === "dsh-client-ui-cpa-quota");
if (!injectedStyle || !injectedStyle.textContent.includes(".cpa-q-arc{") || !injectedStyle.textContent.includes("stroke-linecap:butt")) throw new Error("ring arc still has a round cap that creates a fixed green dot");
// The card is fitted to the room on its side of the ring: above it, anchored by
// the bottom edge so growth extends upward, with max-height bound to that room.
// A fixed top let an expanded "other accounts" group run off the viewport with
// no scrollbar to reach it.
if (tip.style.top !== "auto" || !/^\d+px$/.test(tip.style.bottom)) throw new Error(`tooltip should be bottom-anchored above the ring, got top=${tip.style.top} bottom=${tip.style.bottom}`);
if (!/^\d+px$/.test(tip.style.maxHeight)) throw new Error("tooltip max-height must be sized to the available room: " + tip.style.maxHeight);
// Scrolling inside the card must not rebuild it: the window-level capture
// listener used to re-render on every wheel tick, resetting scrollTop.
const tipFirstRow = tip.children[0];
for (const listener of windowStub.windowListeners.get("scroll") ?? []) listener({ type: "scroll", target: tip });
if (tip.children[0] !== tipFirstRow) throw new Error("internal card scroll rebuilt the tooltip content");

gptDot.dispatchEvent({ type: "mouseenter" });
await new Promise((r) => setTimeout(r, 30));
// Tier 1 (usage ledger): gpt-5.5 was served by codex-acc five minutes ago —
// the account shows with the "使用中" badge and a last-used note. codex-bare
// declares only gpt-5.5-mini and has no recent gpt-5.5 traffic, so both the
// registry and the ledger exclude it.
if (!treeText(tip).includes("codex-acc")) throw new Error("gpt-5.5 must resolve to the codex account that declares and served it: " + treeText(tip));
if (treeText(tip).includes("codex-bare") || treeText(tip).includes("ag-acc") || treeText(tip).includes("claude-acc") || treeText(tip).includes("kimi-acc")) throw new Error("gpt-5.5 tooltip leaked accounts that do not serve it: " + treeText(tip));
if (!treeText(tip).includes("使用中")) throw new Error("in-use badge missing from the gpt-5.5 tooltip: " + treeText(tip));
if (!treeText(tip).includes("分钟前")) throw new Error("last-used note missing from the in-use account: " + treeText(tip));

// Ledger persistence: in-window events are kept (the 30h-old gemini event is
// pruned by the 7-day rule only much later — here it must survive), and the
// queue replay must not duplicate entries.
const ledgerRaw = JSON.parse(windowStub.localStorage.getItem("dsh-cpa-quota:ledger:cpa-fixture.example.test"));
if (!Array.isArray(ledgerRaw.ev) || ledgerRaw.ev.length !== 2) throw new Error("ledger must hold the 2 in-window events, got " + JSON.stringify(ledgerRaw.ev));
const ledgerNames = new Set(ledgerRaw.ev.map((e) => e.a));
if (ledgerNames.size !== 2 || !ledgerNames.has("codex-acc") || !ledgerNames.has("ag-acc")) throw new Error("ledger names wrong: " + JSON.stringify([...ledgerNames]));

// A model whose NAME reveals no family falls back to the DSH provider id —
// but the registry still rules: nothing declares super-model-x, so the
// tooltip must say "no matching" instead of listing guesses.
function ringOfTrigger(t) { return ringOf(t); }
const superXDot = ringOfTrigger(superXTrigger);
if (!superXDot) throw new Error("super-model-x (CPA openai provider) must get a ring");
superXDot.dispatchEvent({ type: "mouseenter" });
await new Promise((r) => setTimeout(r, 30));
const superXText = treeText(tip);
if (!superXText.includes("没有匹配的厂商额度") && !superXText.includes("no matching provider quota")) throw new Error("undeclared model must report no matching account: " + superXText);
if (superXText.includes("codex-acc") || superXText.includes("ag-acc")) throw new Error("undeclared model must not list accounts whose registry excludes it");

// BUG 3: when BOTH signals fail, the accounts that cannot be excluded are
// listed with an explicit hint — no silent all-account dump.
const anotherYDot = ringOfTrigger(anotherYTrigger);
if (!anotherYDot) throw new Error("another-model-y (CPA neutral provider, unknown family) must get a ring");
anotherYDot.dispatchEvent({ type: "mouseenter" });
await new Promise((r) => setTimeout(r, 30));
const anotherYText = treeText(tip);
if (!anotherYText.includes("compat-acc")) throw new Error("unknown-family fallback must list the compat account (no registry to exclude it): " + anotherYText);
if (anotherYText.includes("codex-acc") || anotherYText.includes("ag-acc") || anotherYText.includes("kimi-acc")) throw new Error("accounts declaring other models must stay excluded: " + anotherYText);
if (!anotherYText.includes("无法从模型名识别")) throw new Error("unknown-family tooltip must carry the all-accounts hint: " + anotherYText);
if (anotherYText.includes("缺少")) throw new Error("no account may surface the missing-id error anymore");
// The keyless other-cpa instance still shows the paste-key hint, not accounts.
anotherYDot.dispatchEvent({ type: "mouseleave" });
claudeDot.dispatchEvent({ type: "mouseenter" });
await new Promise((r) => setTimeout(r, 30));
if (!treeText(tip).includes("management key") && !treeText(tip).includes("设置")) throw new Error("keyless instance tooltip must show the paste-key hint: " + treeText(tip));

// Cross-channel: claude-opus-4-6 is declared by BOTH Antigravity accounts and
// the Claude OAuth account — CPA load-balances between the channels, so all
// three must appear, each with its channel badge.
const claudeOpusTrigger = makeTrigger("claude-opus-4-6");
const anotherOpusTrigger = makeTrigger("claude-opus-4-6");
documentStub.querySelectorAll = () => [geminiTrigger.children[0], gptTrigger.children[0], claudeOpusTrigger.children[0], claudeTrigger.children[0], deepseekTrigger.children[0], superXTrigger.children[0], anotherYTrigger.children[0], anotherOpusTrigger.children[0]];
observers.at(-1)?.trigger();
await new Promise((r) => setTimeout(r, 30));
const opusDotA = ringOfTrigger(claudeOpusTrigger);
const opusDotB = ringOfTrigger(anotherOpusTrigger);
if (!opusDotA || !opusDotB) throw new Error("claude-opus rings missing on both CPA-backed providers");
opusDotA.dispatchEvent({ type: "mouseenter" });
await new Promise((r) => setTimeout(r, 30));
const opusTextA = treeText(tip);
// Precise matching: ag-acc and claude-acc both DECLARE claude-opus-4-6 (both
// channels shown with their badges); ag-second's registry lists gemini only,
// so it is correctly excluded.
for (const acc of ["ag-acc", "claude-acc"]) {
  if (!opusTextA.includes(acc)) throw new Error("cross-channel claude model must show both channels' accounts, missing " + acc + ": " + opusTextA);
}
if (opusTextA.includes("ag-second") || opusTextA.includes("codex-acc") || opusTextA.includes("kimi-acc") || opusTextA.includes("xai-acc")) throw new Error("cross-channel tooltip leaked accounts that do not declare the model: " + opusTextA);
opusDotA.dispatchEvent({ type: "mouseleave" });
opusDotB.dispatchEvent({ type: "mouseenter" });
await new Promise((r) => setTimeout(r, 30));
const opusTextB = treeText(tip);
for (const acc of ["ag-acc", "claude-acc"]) {
  if (!opusTextB.includes(acc)) throw new Error("second provider's claude-opus tooltip missing " + acc + ": " + opusTextB);
}
opusDotB.dispatchEvent({ type: "mouseleave" });

// A fresh keyless ring shouldn't re-fetch every other instance on hover.
const callsBeforeHover = apiCalls.length;
claudeDot.dispatchEvent({ type: "mouseenter" });
if (apiCalls.length !== callsBeforeHover) throw new Error("keyless hover started an unnecessary refresh");
// Start a config refresh and leave before it completes. Extend the usage
// window so the 30h Gemini record puts the second account in a folded group.
const fireWindow = (type, event) => { for (const fn of windowStub.windowListeners.get(type) ?? []) fn(event); };
const beforeHoverConfig = windowStub.localStorage.getItem("dsh-cpa-quota:config");
windowStub.localStorage.setItem("dsh-cpa-quota:config", JSON.stringify({ ...JSON.parse(beforeHoverConfig), usageWindowMinutes: 2880 }));
fireWindow("dsh-cpa-quota:config-changed", {});
claudeDot.dispatchEvent({ type: "mouseleave" });
await new Promise((r) => setTimeout(r, 230));
const visibleTip = () => body.children.find((c) => c.getAttribute("data-cpa-quota-tip") !== null);
if (visibleTip()) throw new Error("quota refresh stranded the tooltip after mouseleave");
geminiDot.dispatchEvent({ type: "mouseenter" });
geminiDot.dispatchEvent({ type: "mouseleave" });
const hoveredTip = visibleTip();
hoveredTip.dispatchEvent({ type: "mouseenter" });
await new Promise((r) => setTimeout(r, 230));
if (visibleTip() !== hoveredTip) throw new Error("crossing into the tooltip must keep it open");
const ringObserver = observers.at(-1);
const savedRaf = windowStub.requestAnimationFrame;
windowStub.requestAnimationFrame = () => { throw new Error("tooltip-only mutations scheduled a full DOM pass"); };
ringObserver.trigger([{ target: hoveredTip.firstChild }]);
windowStub.requestAnimationFrame = savedRaf;
const othersToggle = hoveredTip.children.find((node) => node.className === "cpa-q-others-head");
if (!othersToggle || treeText(hoveredTip).includes("ag-second")) throw new Error("folded accounts rendered before expansion");
othersToggle.click();
if (!treeText(hoveredTip).includes("ag-second")) throw new Error("expanding must render the other account");
othersToggle.click();
othersToggle.click();
if (treeText(hoveredTip).split("ag-second").length !== 2) throw new Error("re-expansion duplicated account rows");
if (beforeHoverConfig === null) windowStub.localStorage.removeItem("dsh-cpa-quota:config");
else windowStub.localStorage.setItem("dsh-cpa-quota:config", beforeHoverConfig);
fireWindow("pointerdown", { target: hoveredTip.firstChild });
if (!visibleTip()) throw new Error("clicking inside the tooltip must keep it open");
fireWindow("keydown", { key: "Escape" });
if (visibleTip()) throw new Error("Escape must dismiss the tooltip");
geminiDot.dispatchEvent({ type: "mouseenter" });
fireWindow("pointerdown", { target: body });
if (visibleTip()) throw new Error("an outside press must dismiss the tooltip");
geminiDot.dispatchEvent({ type: "mouseenter" });
fireWindow("blur", {});
if (visibleTip()) throw new Error("window blur must dismiss the tooltip");
geminiDot.dispatchEvent({ type: "mouseenter" });

// A React screen switch remounts the trigger. The existing ring should be
// reused by model identity instead of disappearing until a later refresh.
const replacement = makeTrigger("gemini-3.7-flash-high");
documentStub.querySelectorAll = () => [replacement.children[0], claudeTrigger.children[0], deepseekTrigger.children[0]];
observers.at(-1)?.trigger();
await new Promise((r) => setTimeout(r, 30));
const replacementDot = ringOf(replacement);
if (!replacementDot) throw new Error("ring missing after trigger remount");
if (replacementDot !== geminiDot) throw new Error("ring DOM was recreated instead of being reused during remount");
if (visibleTip()) throw new Error("remounting the anchor must dismiss the old tooltip");
for (const type of ["click", "mouseenter", "mouseleave"]) {
  if (replacementDot.listeners.get(type)?.length !== 1) throw new Error(`duplicate ${type} handlers after remount`);
}

// Switching the same mounted button to a known non-CPA provider must remove
// the old ring immediately instead of leaving an empty placeholder behind.
replacement.children[0].firstElementChild.textContent = "DeepSeek V4 Flash";
documentStub.querySelectorAll = () => [replacement.children[0], claudeTrigger.children[0], deepseekTrigger.children[0]];
observers.at(-1)?.trigger();
await new Promise((r) => setTimeout(r, 30));
if (ringOf(replacement) !== null) throw new Error("non-CPA model retained an empty quota ring");

// BUG 1: a transiently unreachable base retries quickly instead of staying
// ring-less for an hour; confirmed verdicts keep the long cache. (Runs after
// the DOM-pass assertions: this re-apply creates a fresh plugin instance.)
// Same pass: with the only matching account disabled, the ring must go GRAY
// (pending) instead of promising green quota.
const probeCache = JSON.parse(windowStub.localStorage.getItem("dsh-cpa-quota:probe.v2"));
probeCache["flake.example"].at -= 2.5 * 60 * 1000;      // past the 2-minute retry TTL
probeCache["cpa-fixture.example.test"].at -= 30 * 60 * 1000; // well within the 1h TTL
windowStub.localStorage.setItem("dsh-cpa-quota:probe.v2", JSON.stringify(probeCache));
authFiles.files[0].disabled = true;
apiCalls.length = 0;
// The cpa-off instance ships with CPA's usage-statistics toggle OFF — the
// card must offer the one-click enable (PUT) for it.
mod.apply(ctx, {
  instances: [
    ...yamlConfig.instances,
    { baseURL: "https://cpa-off.example/v1", managementKey: "off-key" },
  ],
  refreshMinutes: 5,
});
await new Promise((r) => setTimeout(r, 600));
const reProbes = apiCalls.filter((c) => c.url.includes("usage-statistics-enabled"));
if (!reProbes.some((c) => c.url.includes("flake.example"))) throw new Error("unreachable base must be re-probed after the retry TTL");
if (reProbes.some((c) => c.url.includes("cpa-fixture"))) throw new Error("confirmed CPA base must keep its 1h probe cache");
const gptLateTrigger = makeTrigger("gpt-5.5");
documentStub.querySelectorAll = () => [gptLateTrigger.children[0]];
observers.at(-1)?.trigger();
await new Promise((r) => setTimeout(r, 30));
const gptLateRing = ringOf(gptLateTrigger);
if (!gptLateRing) throw new Error("late gpt ring missing");
if (gptLateRing.getAttribute("data-cpa-level") !== "pending") throw new Error("all-disabled match must yield a gray ring, got " + gptLateRing.getAttribute("data-cpa-level"));
authFiles.files[0].disabled = false;

// --- settings card render harness ---
const cardComponent = card.component;
if (typeof cardComponent !== "function") throw new Error("settings card component not captured");
// The user has pasted the cpa-off management key — the row is keyed, so the
// one-click enable button renders on it.
windowStub.localStorage.setItem("dsh-cpa-quota:config", JSON.stringify({
  instances: [{ baseURL: "https://cpa-off.example/v1", managementKey: "off-key" }],
}));

// Collapsed by default: only the header renders. The old health dot next to
// the title is gone (v0.8.1) — the card header is plain title/description.
let tree = renderComponent(cardComponent);
let root = tree.children[0];
if (root.props.className !== "cpa-q-card") throw new Error("card root class wrong");
if (findInTree(root, (n) => n.props?.className === "cpa-q-card-dot").length !== 0) throw new Error("health dot must stay removed from the card header");
const toggle = root.children[0];
if (toggle.props.className !== "cpa-q-card-toggle" || toggle.props["aria-expanded"] !== false) throw new Error("collapsed card must render the toggle button");
if (root.children[1] !== null) throw new Error("collapsed card must not render a body");
const heading = toggle.children[0];
const titleEls = findInTree(heading, (n) => n.props?.className === "cpa-q-card-title");
if (titleEls.length !== 1 || !String(titleEls[0].children[0]).includes("CliProxyAPI")) throw new Error("card title missing from the collapsed header");
const chevron = toggle.children[1];
if (chevron.props.className !== "cpa-q-card-chevron") throw new Error("chevron missing");

// Expanding renders the body with instance rows and DomSlot panels.
toggle.props.onClick();
tree = renderComponent(cardComponent);
root = tree.children[0];
if (root.children[1] === null) throw new Error("expanded card must render a body");
const bodyEl = root.children[1];
const instRows = findInTree(bodyEl, (n) => n.props?.className === "cpa-q-inst");
// Rows: cpa-fixture (serves gpt-5.5/gemini), other-cpa (keyless), cpa-off
// (usage statistics OFF — the one-click enable target).
if (instRows.length !== 3) throw new Error("expected three discovered instance rows, got " + instRows.length);
const domSlots = findInTree(bodyEl, (n) => typeof n.tag === "function" && n.tag.name === "DomSlot");
if (domSlots.length !== 3) throw new Error("expected one accounts panel per instance, got " + domSlots.length);
const notes1 = memoTrace.filter((m) => m.key.startsWith("DomSlot#"));
if (notes1.length !== 3) throw new Error("one memoized panel per DomSlot expected, got " + notes1.length);
// Row 1 (cpa-off, keyed): accounts from the shared auth-files fixture — the
// CPA-management-style all-accounts view.
if (notes1[0].value.className !== "cpa-q-accounts") throw new Error("panel with quota data must render the accounts container: " + notes1[0].value.className);
const panelText = treeText(notes1[0].value);
for (const name of ["codex-acc", "ag-acc", "ag-second", "claude-acc", "kimi-acc", "xai-acc", "xai-paid-acc", "compat-acc"]) {
  if (!panelText.includes(name)) throw new Error("all-accounts panel must list " + name + "; got: " + panelText);
}
if (!panelText.includes("5小时窗口") || !panelText.includes("每周窗口")) throw new Error("panel must render quota windows");
// Regression: when a host only exposes the Claude/GPT summary group, the
// Gemini fallback must collapse per-model buckets into one group row instead
// of rendering ~20 identical "5小时窗口" rows (idx-7 = ag-second fixture).
const accountSections = [];
const collectAccounts = (node) => {
  if (node === null || typeof node !== "object") return;
  if (node.className === "cpa-q-acc") accountSections.push(node);
  for (const child of node.children ?? []) collectAccounts(child);
};
collectAccounts(notes1[0].value);
const agSecondSection = accountSections.find((node) => treeText(node).includes("ag-second"));
if (!agSecondSection) throw new Error("ag-second section missing from all-accounts panel");
const quotaRowCount = (node) => {
  let count = node.className === "cpa-q-row" ? 1 : 0;
  for (const child of node.children ?? []) count += quotaRowCount(child);
  return count;
};
if (quotaRowCount(agSecondSection) > 4) {
  throw new Error("Gemini fallback rendered duplicate per-model rows: " + quotaRowCount(agSecondSection));
}
if (!treeText(agSecondSection).includes("Gemini 模型") || !treeText(agSecondSection).includes("80%")) {
  throw new Error("Gemini fallback must render one group row with the conservative remaining fraction: " + treeText(agSecondSection));
}
// Per-channel display assertions: every provider path must format its windows
// and percentages in the same Chinese UI vocabulary.
const sectionFor = (name) => accountSections.find((node) => treeText(node).includes(name));
const expectSection = (name, fragments) => {
  const section = sectionFor(name);
  if (!section) throw new Error("account section missing: " + name);
  const content = treeText(section);
  for (const fragment of fragments) {
    if (!content.includes(fragment)) throw new Error(`${name} quota row missing "${fragment}": ${content}`);
  }
};
expectSection("codex-acc", ["5小时窗口", "每周窗口", "58%", "19%"]);
expectSection("claude-acc", ["5小时窗口", "每周窗口", "75%", "57%"]);
expectSection("kimi-acc", ["每周窗口", "80%"]);
expectSection("xai-acc", ["每周额度", "月度额度", "80%", "90%"]);
expectSection("xai-paid-acc", ["账户可用性", "额度可用"]);
expectSection("compat-acc", ["该厂商无额度查询接口"]);
expectSection("ag-acc", ["Gemini 模型", "Claude 和 GPT 模型", "60%", "10%", "75%"]);
// Row 2 (cpa-fixture) also has a usable snapshot: same all-accounts view.
if (notes1[1].value.className !== "cpa-q-accounts") throw new Error("second keyed panel must render the accounts container: " + notes1[1].value.className);
// Row 3 (other-cpa) is keyless: the panel shows the paste-key hint.
if (notes1[2].value.className !== "cpa-q-accounts-note") throw new Error("keyless panel must render the paste-key note: " + notes1[2].value.className);
if (!/management key|管理密钥|填入/.test(treeText(notes1[2].value))) throw new Error("keyless instance panel must show the paste-key hint");
// Row 3 (cpa-off): usage statistics OFF → the stats-off badge and the
// one-click enable button must render.
const offRow = instRows.find((row) => String(row.props.key ?? "").includes("cpa-off"));
if (!offRow) throw new Error("cpa-off row missing from the card");
const offStatsNote = findInTree(offRow, (n) => hasLabel(n, "用量统计未开启"))[0];
if (!offStatsNote) throw new Error("stats-off badge missing on the cpa-off row");
const offEnableBtn = findInTree(offRow, (n) => typeof n.props?.onClick === "function" && hasLabel(n, "开启"))[0];
if (!offEnableBtn) throw new Error("one-click enable button missing on the cpa-off row");
offEnableBtn.props.onClick();
await new Promise((r) => setTimeout(r, 30));
const putUsageCall = apiCalls.filter((c) => c.init && c.init.method === "PUT" && c.url.includes("cpa-off") && c.url.includes("usage-statistics-enabled"))[0];
if (!putUsageCall) throw new Error("enable must PUT to CPA's usage-statistics-enabled endpoint");
const putBody = JSON.parse(putUsageCall.init.body);
if (putBody.value !== true) throw new Error("enable PUT must carry {value:true}: " + JSON.stringify(putUsageCall.body));
// BUG 4 regression: the enable PUT must target an absolute URL. Building it
// from `baseKey` (which strips the scheme) made fetch throw "unknown scheme".
// This fake fetch matches by substring, so it passed a scheme-less URL.
if (!/^https?:\/\//.test(putUsageCall.url)) {
  throw new Error("enable PUT URL must be absolute: " + putUsageCall.url);
}
if (putUsageCall.url !== "https://cpa-off.example/v0/management/usage-statistics-enabled") {
  throw new Error("enable PUT URL must keep the instance origin: " + putUsageCall.url);
}
// The toggle GET must be absolute as well.
if (!probeCalls.some((c) => c.url === "https://cpa-off.example/v0/management/usage-statistics-enabled")) {
  throw new Error("usage-statistics GET must be absolute too: " + JSON.stringify(probeCalls.map((c) => c.url)));
}
// Re-render: the stats-off badge and the enable button clear.
tree = renderComponent(cardComponent);
const offRowAfter = findInTree(tree, (n) => n.props?.className === "cpa-q-inst" && String(n.props.key ?? "").includes("cpa-off"))[0];
if (!offRowAfter) throw new Error("cpa-off row vanished after enable");
if (treeText(offRowAfter).includes("用量统计未开启") || treeText(offRowAfter).includes("usage stats off")) throw new Error("stats-off badge must clear after enable: " + treeText(offRowAfter));
if (findInTree(offRowAfter, (n) => typeof n.props?.onClick === "function" && hasLabel(n, "开启")).length > 0) throw new Error("enable button must clear after enable");

// BUG 1 regression: a clock tick re-renders the card with unchanged quota —
// the mounted panel node must keep its identity so the user's scroll position
// survives (deps [instanceKey, quota] are stable).
const quotaBefore = domSlots[0].props.quota;
tree = renderComponent(cardComponent);
const domSlotsAfter = findInTree(tree, (n) => typeof n.tag === "function" && n.tag.name === "DomSlot");
if (domSlotsAfter[0].props.quota !== quotaBefore) throw new Error("quota snapshot identity must stay stable across clock ticks");
const notes2 = memoTrace.filter((m) => m.key.startsWith("DomSlot#"));
if (notes2.length !== notes1.length) throw new Error("panel count changed across clock ticks");
for (let i = 0; i < notes1.length; i += 1) {
  if (notes2[i].value !== notes1[i].value) {
    throw new Error("panel DOM node must be reused across clock-tick re-renders (scroll would reset)");
  }
}

// BUG 3: saving a key must persist the keyed row and drop empty-key
// discovered rows from localStorage. (onChange first, then a re-render —
// real React commits the draft before the blur event fires.)
const keyedRow = instRows.find((row) => String(row.props.key ?? "").includes("cpa-fixture")) ?? instRows[0];
const keyInput = findInTree(keyedRow, (n) => n.props?.className === "cpa-q-input" && n.props?.type === "password")[0];
keyInput.props.onChange({ target: { value: "sk-test-1" } });
tree = renderComponent(cardComponent);
const refreshedRow = findInTree(tree, (n) => n.props?.className === "cpa-q-inst" && String(n.props.key ?? "").includes("cpa-fixture"))[0];
const refreshedInput = findInTree(refreshedRow, (n) => n.props?.className === "cpa-q-input" && n.props?.type === "password")[0];
if (refreshedInput.props.value !== "sk-test-1") throw new Error("drafted key must render back into the input, got: " + refreshedInput.props.value);
refreshedInput.props.onBlur();
const savedConfig = JSON.parse(windowStub.localStorage.getItem("dsh-cpa-quota:config"));
if (!savedConfig.instances.some((i) => i.baseURL.includes("cpa-fixture") && i.managementKey === "sk-test-1")) throw new Error("saved key row missing from localStorage: " + JSON.stringify(savedConfig));
if (savedConfig.instances.some((i) => i.managementKey === "")) throw new Error("empty-key discovered rows must not be persisted: " + JSON.stringify(savedConfig));

// Manual instance add and remove: manually added instances must carry the
// "移除" button and be cleanly removable from localStorage.
let newBaseInput = findInTree(tree, (n) => n.props?.placeholder?.includes("手动添加实例"))[0];
let addBtn = findInTree(tree, (n) => typeof n.props?.onClick === "function" && hasLabel(n, "添加"))[0];
if (!newBaseInput || !addBtn) throw new Error("manual instance add input or button missing");
newBaseInput.props.onChange({ target: { value: "https://manual.example/v1" } });
tree = renderComponent(cardComponent);
addBtn = findInTree(tree, (n) => typeof n.props?.onClick === "function" && hasLabel(n, "添加"))[0];
addBtn.props.onClick();

tree = renderComponent(cardComponent);
const manualRow = findInTree(tree, (n) => n.props?.className === "cpa-q-inst" && String(n.props.key ?? "").includes("manual.example"))[0];
if (!manualRow) throw new Error("manually added instance not rendered in settings card");
const removeBtn = findInTree(manualRow, (n) => typeof n.props?.onClick === "function" && hasLabel(n, "移除"))[0];
if (!removeBtn) throw new Error("manually added instance MUST render a remove (移除) button");

removeBtn.props.onClick();
tree = renderComponent(cardComponent);
const manualRowAfter = findInTree(tree, (n) => n.props?.className === "cpa-q-inst" && String(n.props.key ?? "").includes("manual.example"))[0];
if (manualRowAfter) throw new Error("manually added instance still present after clicking remove");
const configAfterRemove = JSON.parse(windowStub.localStorage.getItem("dsh-cpa-quota:config"));
if (configAfterRemove.instances.some((i) => i.baseURL.includes("manual.example"))) throw new Error("removed instance still present in localStorage");

// BUG 2: account probes run through a bounded pool — 12 accounts must never
// exceed 5 simultaneous upstream calls, and every account still resolves.
// (The localStorage config from the BUG 3 save is cleared so exactly one
// keyed instance refreshes; the pool is per instance.)
windowStub.localStorage.store.delete("dsh-cpa-quota:config");
const poolAuthFiles = { files: Array.from({ length: 12 }, (_, i) => ({ auth_index: `p-${i}`, name: `acc-${i}`, provider: "codex", status: "available", id_token: `x.${Buffer.from(JSON.stringify({ chatgpt_account_id: `acct-${i}` })).toString("base64url")}.y` })) };
let inflight = 0;
let peak = 0;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.endsWith("/v0/management/auth-files")) return { ok: true, status: 200, text: async () => JSON.stringify(poolAuthFiles) };
  if (u.endsWith("/v0/management/usage-statistics-enabled")) return { ok: false, status: 401, text: async () => '{"error":"management key required"}' };
  if (u.endsWith("/v0/management/api-call")) {
    inflight += 1;
    peak = Math.max(peak, inflight);
    await new Promise((r) => realSetTimeout(r, 25));
    inflight -= 1;
    return {
      ok: true, status: 200,
      text: async () => JSON.stringify({
        status_code: 200,
        body: JSON.stringify({ plan_type: "pro", rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 18000, reset_after_seconds: 3600 } } }),
      }),
    };
  }
  throw new Error(`unexpected fetch ${u}`);
};
documentStub.querySelectorAll = () => [];
mod.apply(ctx, { instances: [{ baseURL: "https://pool.example/v1", managementKey: "pool-key" }], refreshMinutes: 5 });
await new Promise((r) => setTimeout(r, 700));
if (peak === 0 || peak > 5) throw new Error("account probes must stay inside the concurrency pool, peak=" + peak);

// BUG 2 (timeout): a hung upstream aborts after the request ceiling and the
// refresh cycle completes — it never wedges the `refreshing` flag.
const realWindowSetTimeout = windowStub.setTimeout;
windowStub.setTimeout = (fn, ms, ...rest) => (ms >= 5000 ? realWindowSetTimeout(fn, 5, ...rest) : realWindowSetTimeout(fn, ms, ...rest));
let hangAborted = false;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.endsWith("/v0/management/auth-files")) return { ok: true, status: 200, text: async () => JSON.stringify({ files: [{ auth_index: "hang-1", name: "hang-acc", provider: "codex", status: "available", id_token: `x.${Buffer.from(JSON.stringify({ chatgpt_account_id: "hang" })).toString("base64url")}.y` }] }) };
  if (u.endsWith("/v0/management/usage-statistics-enabled")) return { ok: false, status: 401, text: async () => '{"error":"management key required"}' };
  if (u.endsWith("/v0/management/api-call")) {
    await new Promise((resolve, reject) => {
      if (init.signal) {
        init.signal.addEventListener("abort", () => {
          hangAborted = true;
          reject(new Error("aborted"));
        });
      } else reject(new Error("no signal"));
      // never resolves on its own
    });
  }
  throw new Error(`unexpected fetch ${u}`);
};
documentStub.querySelectorAll = () => [];
mod.apply(ctx, { instances: [{ baseURL: "https://hang.example/v1", managementKey: "hang-key" }], refreshMinutes: 5 });
await new Promise((r) => setTimeout(r, 300));
windowStub.setTimeout = realWindowSetTimeout;
if (!hangAborted) throw new Error("hung upstream request must be aborted by the per-request timeout");
// The cycle must still be alive: a follow-up refresh reaches the wire again.
apiCalls.length = 0;
const realFetch5 = globalThis.fetch;
globalThis.fetch = async (url, init) => { apiCalls.push({ url: String(url), init }); return realFetch5(url, init); };
mod.apply(ctx, { instances: [{ baseURL: "https://hang2.example/v1", managementKey: "hang-key" }], refreshMinutes: 5 });
await new Promise((r) => setTimeout(r, 300));
if (!apiCalls.some((c) => c.url.includes("hang2.example") && c.url.includes("auth-files"))) throw new Error("refresh cycle wedged after a timeout — later refreshes never ran");

// --- packaging contract (dsh plugin add / awesome-dsh-plugin listing) ---
// `dsh.client` alone is NOT installable — the listing and `dsh plugin add`
// both key off the `dsh.bundle` manifest, so a regression here is fatal.
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
if (pkg.dsh?.bundle?.patch === undefined) throw new Error("package.json must declare dsh.bundle.patch — dsh.client alone is not installable via dsh plugin add");
if (pkg.dsh?.client?.platform !== "web") throw new Error("dsh.client.platform=web must stay declared alongside the bundle");
const bundlePatch = readFileSync(new URL("../" + pkg.dsh.bundle.patch, import.meta.url), "utf8");
if (!bundlePatch.includes("id: ui-cpa-quota") || !bundlePatch.includes("name: dsh-client-ui-cpa-quota")) throw new Error("bundle patch must insert the ui-cpa-quota loader entry");
const shots = JSON.parse(readFileSync(new URL("../screenshots.json", import.meta.url), "utf8"));
if (!Array.isArray(shots) || shots.length < 1 || shots.length > 8) throw new Error("screenshots.json must list 1-8 image paths");
for (const shot of shots) {
  try {
    readFileSync(new URL("../" + shot, import.meta.url));
  } catch {
    throw new Error("screenshots.json points at a missing file: " + shot);
  }
}

// --- Ring navigation advances on host renders, not fixed-delay timers. ---
const sectionTree = renderComponent(quotaSection.component);
if (!findInTree(sectionTree, (n) => n.props?.className === "cpa-q-card-toggle" && n.props["aria-expanded"]).length) {
  throw new Error("the standalone settings section must start expanded");
}
const clicked = [];
function makeButtonFixture(label) {
  const b = makeEl("button");
  b.textContent = label;
  b.addEventListener("click", () => clicked.push(label));
  return b;
}
const settingsFixture = makeButtonFixture("设置");
const pluginsFixture = makeButtonFixture("插件");
const toggleFixture = makeButtonFixture("展开");
const hostRender = async () => {
  ringObserver.trigger();
  await new Promise((resolve) => windowStub.requestAnimationFrame(resolve));
};
const expectClicks = (...expected) => {
  if (JSON.stringify(clicked) !== JSON.stringify(expected)) throw new Error(`expected ${expected}, got ${clicked}`);
};
documentStub.querySelectorAll = (selector) => (selector === "button" ? [settingsFixture, pluginsFixture] : []);
geminiDot.dispatchEvent({ type: "mouseenter" });
if (!visibleTip()) throw new Error("missing pre-click tooltip");
geminiDot.click();
if (visibleTip()) throw new Error("click must hide the tooltip synchronously");
geminiDot.click();
await hostRender();
expectClicks("设置", "插件");
documentStub.querySelector = (selector) => selector === ".cpa-q-card-toggle" ? toggleFixture : null;
await hostRender();
expectClicks("设置", "插件", "展开");
documentStub.querySelector = () => null;

// dsh 0.2.1+ nested walk: "更多" AccountMenu -> "设置" menuitem -> "内置插件"
clicked.length = 0;
const moreFixture = makeButtonFixture("更多");
const menuSettingsFixture = makeButtonFixture("设置");
menuSettingsFixture.setAttribute("role", "menuitem");
const builtinPluginsFixture = makeButtonFixture("内置插件");
const tabFixture = makeButtonFixture("CliProxyAPI 额度");
documentStub.querySelectorAll = (selector) => {
  if (selector === "button") return [moreFixture, pluginsFixture, builtinPluginsFixture];
  if (selector === '[role="tab"]') return [tabFixture];
  if (selector.includes("menuitem") || selector.includes("menu")) return [menuSettingsFixture];
  return [];
};
geminiDot.click();
await hostRender();
await hostRender();
await hostRender();
documentStub.querySelector = (selector) => selector === ".cpa-q-card-toggle" ? toggleFixture : null;
await hostRender();
expectClicks("更多", "设置", "内置插件", "CliProxyAPI 额度", "展开");

// Current DSH: a signed-in account button, a menu item with a shortcut,
// then a dedicated section. Never click the unrelated sidebar Plugins link.
clicked.length = 0;
const accountFixture = makeButtonFixture("Account");
const shortcutFixture = makeButtonFixture("Settings⌘,");
const panelFixture = makeEl("div");
panelFixture.querySelectorAll = (selector) => selector === "nav button" ? [pluginsFixture, tabFixture] : [];
let mountedPanel = null;
documentStub.querySelector = (selector) => {
  if (selector.includes("data-signed-out")) return accountFixture;
  if (selector.includes("data-shortcut-modal")) return mountedPanel;
  return null;
};
documentStub.querySelectorAll = (selector) => {
  if (selector === "button") return [pluginsFixture];
  return selector.includes("menuitem") ? [shortcutFixture] : [];
};
geminiDot.click();
await hostRender();
await hostRender();
expectClicks("Account", "Settings⌘,");
mountedPanel = panelFixture;
await hostRender();
expectClicks("Account", "Settings⌘,", "CliProxyAPI 额度");
mountedPanel = null;
geminiDot.click();
fireWindow("keydown", { key: "Escape" });
await hostRender();
expectClicks("Account", "Settings⌘,", "CliProxyAPI 额度", "Account");
geminiDot.click();
disposeRingInstance();
for (const type of ["pointerdown", "keydown", "blur"]) {
  if (windowStub.windowListeners.get(type)?.length) throw new Error(`leaked ${type} handler`);
}
documentStub.querySelector = () => null;

// --- config import/export ---
globalThis.Blob = class { constructor(parts) { this.content = parts.join(""); } };
globalThis.URL.createObjectURL = () => "blob:mock";
globalThis.URL.revokeObjectURL = () => {};
globalThis.FileReader = class {
  readAsText(file) { this.result = file.__content; this.onload(); }
};
const createdElements = [];
const realCreateElement = documentStub.createElement;
documentStub.createElement = (tag) => { const el = realCreateElement(tag); createdElements.push(el); return el; };
tree = renderComponent(cardComponent);
const exportBtn = findInTree(tree, (n) => typeof n.props?.onClick === "function" && hasLabel(n, "导出配置"))[0];
if (!exportBtn) throw new Error("export button missing");
exportBtn.props.onClick();
const exportedAnchor = createdElements.find((el) => el.tagName === "A" && el.download === "dsh-cpa-quota-config.json");
if (!exportedAnchor || !String(exportedAnchor.href).startsWith("blob:") || exportedAnchor.download !== "dsh-cpa-quota-config.json") throw new Error("export must download a dsh-cpa-quota-config.json blob");
const importBtn = findInTree(tree, (n) => typeof n.props?.onClick === "function" && hasLabel(n, "导入配置"))[0];
if (!importBtn) throw new Error("import button missing");
importBtn.props.onClick();
const picker = createdElements.filter((el) => el.tagName === "INPUT").at(-1);
if (picker === undefined || picker.type !== "file") throw new Error("import must open a file picker");
picker.onchange();
// picker.files[0] → FileReader stub reads file.__content — install a fake file
// through the picker element.
if (picker.files === undefined) {
  Object.defineProperty(picker, "files", { value: [{ __content: JSON.stringify({ refreshMinutes: 7, usageWindowMinutes: 45, instances: [{ baseURL: "https://imported.example/v1", managementKey: "imported-key" }] }) }] });
}
picker.onchange();
await new Promise((r) => setTimeout(r, 30));
const importedConfig = JSON.parse(windowStub.localStorage.getItem("dsh-cpa-quota:config"));
if (!importedConfig.instances.some((i) => i.baseURL.includes("imported.example") && i.managementKey === "imported-key")) throw new Error("imported instance missing from config: " + JSON.stringify(importedConfig));
if (importedConfig.refreshMinutes !== 7) throw new Error("imported refreshMinutes must apply, got " + importedConfig.refreshMinutes);
// The exported config carries usageWindowMinutes; import must round-trip it
// instead of silently resetting the in-use detection window to the default.
if (importedConfig.usageWindowMinutes !== 45) throw new Error("imported usageWindowMinutes must round-trip, got " + importedConfig.usageWindowMinutes);

// 额度快照被替换后,卡片下一次渲染必须换用新面板(非回归)

// --- dsh 0.1.2 RPC face (ConnectionHandle.api removed) ---
// The gateway's remote namespaces carry the same data with flat {ok,value}
// envelopes, and settings.describe() must be called WITHOUT arguments. The
// inject array must declare the namespaces so the runner waits for them.
if (!Array.isArray(mod.inject) || !mod.inject.includes("remote.llm") || !mod.inject.includes("remote.settings")) {
  throw new Error("inject must declare the remote namespaces for dsh 0.1.2: " + JSON.stringify(mod.inject));
}
const ctx012 = {
  get: (name) => {
    if (name === "connection") return {}; // 0.1.2 handle: no .api
    if (name === "remote.llm") return { listConfigurableProviders: async () => ({ ok: true, value: [
      { provider: "cpa012", settingsNs: "llm-012", settingsPath: [] },
    ] }) };
    if (name === "remote.settings") return { describe: async () => ({ ok: true, value: { writable: true, namespaces: [
      { ns: "llm-012", value: { baseURL: "https://cpa-012.example/v1", models: [{ id: "gpt-5.5", name: "gpt-5.5" }] } },
    ] } }) };
    throw new Error(`unexpected service ${name}`);
  },
  slots: { inject: (slot, cb) => { cb(); }, register: () => {} },
  effect: (fn) => { fn(); },
};
const trigger012 = makeTrigger("gpt-5.5");
const prevQueryAll = documentStub.querySelectorAll;
// Later sections replace globalThis.fetch with the timeout-path stub and never
// restore it — route this instance's traffic back to the main fixture stub.
const fetchBefore012 = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.includes("cpa-012.example")) return mainFetch(u, init);
  return fetchBefore012(url, init);
};
documentStub.querySelectorAll = () => [trigger012.children[0]];
mod.apply(ctx012, { instances: [{ baseURL: "https://cpa-012.example/v1", managementKey: "key-012" }], refreshMinutes: 5 });
await new Promise((r) => setTimeout(r, 2000));
globalThis.fetch = fetchBefore012;
documentStub.querySelectorAll = prevQueryAll;
const dot012 = ringOf(trigger012);
if (!dot012) throw new Error("0.1.2 face: ring missing for a model served via the remote namespaces");
if (dot012.getAttribute("data-cpa-base") !== "cpa-012.example") throw new Error("0.1.2 face: ring base wrong: " + dot012.getAttribute("data-cpa-base"));
if (dot012.getAttribute("data-cpa-level") !== "ok") throw new Error("0.1.2 face: ring level wrong: " + dot012.getAttribute("data-cpa-level"));

console.log("SMOKE OK");
console.log("  gemini dot:", geminiDot.getAttribute("data-cpa-level"), "@", geminiDot.getAttribute("data-cpa-base"));
console.log("  claude dot:", claudeDot.getAttribute("data-cpa-level"), "@", claudeDot.getAttribute("data-cpa-base"), "(discovered, keyless)");
console.log("  deepseek: no dot");
console.log("  settings card registered:", card.def.name + "#" + card.def.key);
console.log("  collapsed header: no health dot / body hidden; pool peak:", peak, "/ timeout path exercised");
console.log("  dsh 0.1.2 remote face: gpt-5.5 ring", dot012.getAttribute("data-cpa-level"), "@", dot012.getAttribute("data-cpa-base"));

// --- node half: the host-side config schema must not strip usageWindowMinutes ---
const nodeHalf = await import("../lib/index.js");
const normalized = nodeHalf.normalizeConfig({ refreshMinutes: 5, usageWindowMinutes: 30, instances: [{ baseURL: "https://x.example/v1", managementKey: "k", extra: "dropped" }] });
if (normalized.usageWindowMinutes !== 30) throw new Error("node normalizeConfig must keep usageWindowMinutes, got " + JSON.stringify(normalized));
if (normalized.refreshMinutes !== 5) throw new Error("node normalizeConfig must keep refreshMinutes");
if (nodeHalf.normalizeConfig({}).usageWindowMinutes !== 1440) throw new Error("node normalizeConfig default window must be 1440");
if (nodeHalf.normalizeConfig({ usageWindowMinutes: 999999 }).usageWindowMinutes !== 10080) throw new Error("node normalizeConfig must clamp the window to 10080");
if (nodeHalf.Config.dict.usageWindowMinutes?.type !== "number") throw new Error("node Config schema must declare usageWindowMinutes");
console.log("  node half: usageWindowMinutes survives host-side normalization");
