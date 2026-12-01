import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";

function loadTsModule(relativePath) {
  const source = readFileSync(new URL(relativePath, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const loaded = { exports: {} };
  vm.runInNewContext(compiled, {
    module: loaded,
    exports: loaded.exports,
    require: createRequire(new URL("../package.json", import.meta.url)),
    process,
    Buffer,
    URL,
    Date,
    Map,
    Set,
  });
  return loaded.exports;
}

const csrfMod = loadTsModule("../features/auth/csrf.ts");
const rateLimitMod = loadTsModule("../features/auth/rate-limit.ts");

function fakeRequest({ protocol = "http:", headers = {} } = {}) {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    nextUrl: { protocol },
    headers: {
      get(name) {
        return map.get(name.toLowerCase()) ?? null;
      },
    },
  };
}

test("isSecureRequest honors x-forwarded-proto behind reverse proxy", () => {
  assert.equal(csrfMod.isSecureRequest(fakeRequest({ protocol: "http:", headers: { "x-forwarded-proto": "https" } })), true);
  assert.equal(csrfMod.isSecureRequest(fakeRequest({ protocol: "http:", headers: { "x-forwarded-proto": "https, http" } })), true);
  assert.equal(csrfMod.isSecureRequest(fakeRequest({ protocol: "https:", headers: { "x-forwarded-proto": "http" } })), false);
  assert.equal(csrfMod.isSecureRequest(fakeRequest({ protocol: "https:" })), true);
});

test("isSecureRequest falls back to HTTPS allowed origins in production", () => {
  const prevEnv = process.env.NODE_ENV;
  const prevOrigins = process.env.OTTORESTART_ALLOWED_ORIGINS;
  try {
    process.env.NODE_ENV = "production";
    process.env.OTTORESTART_ALLOWED_ORIGINS = "https://omt.automatonsoft.de";
    assert.equal(csrfMod.isSecureRequest(fakeRequest({ protocol: "http:" })), true);

    process.env.NODE_ENV = "development";
    assert.equal(csrfMod.isSecureRequest(fakeRequest({ protocol: "http:" })), false);
  } finally {
    process.env.NODE_ENV = prevEnv;
    if (prevOrigins === undefined) delete process.env.OTTORESTART_ALLOWED_ORIGINS;
    else process.env.OTTORESTART_ALLOWED_ORIGINS = prevOrigins;
  }
});

test("LoginRateLimiter enforces per-user and per-IP limits, resets on success, and bounds memory", () => {
  const limiter = new rateLimitMod.LoginRateLimiter({
    windowMs: 60_000,
    maxUserAttempts: 3,
    maxIpAttempts: 5,
    maxKeys: 10,
  });
  const t0 = 1_700_000_000_000;

  assert.equal(limiter.check("1.2.3.4", "alice", t0).allowed, true);
  limiter.recordFailure("1.2.3.4", "alice", t0 + 100);
  limiter.recordFailure("1.2.3.4", "alice", t0 + 200);
  limiter.recordFailure("1.2.3.4", "alice", t0 + 300);

  const blocked = limiter.check("1.2.3.4", "alice", t0 + 400);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 59);

  // Different username from same IP is still allowed until IP cap (5)
  assert.equal(limiter.check("1.2.3.4", "bob", t0 + 500).allowed, true);
  limiter.recordFailure("1.2.3.4", "bob", t0 + 600);
  limiter.recordFailure("1.2.3.4", "bob", t0 + 700);
  assert.equal(limiter.check("1.2.3.4", "charlie", t0 + 800).allowed, false);

  // Window expiry clears block
  assert.equal(limiter.check("1.2.3.4", "alice", t0 + 65_000).allowed, true);

  // Successful login resets user bucket
  limiter.recordFailure("5.6.7.8", "dana", t0 + 65_000);
  limiter.recordFailure("5.6.7.8", "dana", t0 + 65_100);
  limiter.recordFailure("5.6.7.8", "dana", t0 + 65_200);
  assert.equal(limiter.check("5.6.7.8", "dana", t0 + 65_300).allowed, false);
  limiter.reset("5.6.7.8", "dana");
  assert.equal(limiter.check("5.6.7.8", "dana", t0 + 65_400).allowed, true);

  // Bounded capacity under random IP flood
  for (let i = 0; i < 50; i += 1) {
    limiter.recordFailure(`10.0.0.${i}`, `user${i}`, t0 + 70_000 + i);
  }
  assert.ok(limiter.size() <= 11);
});

test("extractClientIp prefers first x-forwarded-for address", () => {
  const ip = rateLimitMod.extractClientIp(fakeRequest({
    headers: { "x-forwarded-for": "203.0.113.10, 10.0.0.1", "x-real-ip": "10.0.0.2" },
  }));
  assert.equal(ip, "203.0.113.10");
});
