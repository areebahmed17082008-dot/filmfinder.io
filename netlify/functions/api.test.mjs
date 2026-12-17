// Run with: npm test   (uses an in-memory store, no Netlify account needed)
import assert from "node:assert/strict";
import { handle, useStoreForTests, cleanLibrary, mergeLibraries } from "./api.mjs";

const mem = new Map();
useStoreForTests({
  async get(k, o) { const v = mem.get(k); if (v === undefined) return null; return o && o.type === "json" ? JSON.parse(v) : v; },
  async set(k, v, o) { if (o && o.onlyIfNew && mem.has(k)) return { modified: false }; mem.set(k, v); return { modified: true }; },
  async setJSON(k, v) { mem.set(k, JSON.stringify(v)); },
  async delete(k) { mem.delete(k); },
});

const call = async (method, path, body, token) => {
  const res = await handle(new Request("http://x" + path, {
    method, headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }));
  return { status: res.status, body: await res.json() };
};

let r = await call("GET", "/api/health");
assert.equal(r.status, 200);

r = await call("POST", "/api/signup", { email: "bad", password: "longenough1" });
assert.equal(r.status, 400);
r = await call("POST", "/api/signup", { email: "a@b.co", password: "short" });
assert.equal(r.status, 400);
r = await call("POST", "/api/signup", { email: "A@b.co", password: "longenough1", name: "Ali" });
assert.equal(r.status, 201);
const token = r.body.token;
assert.ok(!JSON.stringify(r.body).includes("hash"));
r = await call("POST", "/api/signup", { email: "a@b.co", password: "longenough1" });
assert.equal(r.status, 409);

r = await call("POST", "/api/login", { email: "a@b.co", password: "wrongpassword" });
assert.equal(r.status, 401);
r = await call("POST", "/api/login", { email: "nobody@b.co", password: "longenough1" });
assert.equal(r.status, 401);
r = await call("POST", "/api/login", { email: "a@b.co", password: "longenough1" });
assert.equal(r.status, 200);

r = await call("GET", "/api/me");
assert.equal(r.status, 401);
r = await call("GET", "/api/me", null, token + "x");
assert.equal(r.status, 401);
r = await call("GET", "/api/me", null, token);
assert.equal(r.body.user.email, "a@b.co");

// library: save, merge from a second "device", tombstones, validation
const e1 = { id: "e1", title: "Inception", year: 2010, type: "movie", genres: ["Sci-fi"], rating: 4.5, liked: true, date: "2026-01-02", review: "great", u: 100 };
r = await call("PUT", "/api/library", { library: { diary: [e1], lists: [{ id: "l1", name: "Best", items: [{ title: "Moon", year: 2009 }], u: 100 }], watch: [], del: {} } }, token);
assert.equal(r.status, 200);
assert.equal(r.body.library.diary.length, 1);
r = await call("PUT", "/api/library", { library: { diary: [{ ...e1, id: "e2", title: "Her", u: 200, rating: 99 }], del: { e1: 300 } } }, token);
assert.deepEqual(r.body.library.diary.map((x) => x.id), ["e2"]);
assert.equal(r.body.library.diary[0].rating, 5); // clamped
r = await call("GET", "/api/library", null, token);
assert.equal(r.body.library.lists[0].items[0].title, "Moon");
r = await call("PUT", "/api/library", { library: { diary: [{ id: "<script>", title: "<img onerror=x>", u: 1 }] } }, token);
assert.ok(!JSON.stringify(r.body).includes("<script>")); // id characters stripped

// cleaning + merge unit checks
assert.deepEqual(cleanLibrary(null), { diary: [], lists: [], watch: [], del: {} });
const m = mergeLibraries(cleanLibrary({ diary: [{ id: "a", title: "X", u: 5 }] }), cleanLibrary({ diary: [{ id: "a", title: "Y", u: 9 }] }));
assert.equal(m.diary[0].title, "Y");

r = await call("GET", "/api/tmdb?title=Heat");
assert.equal(r.body.enabled, false);
r = await call("DELETE", "/api/account", null, token);
assert.equal(r.status, 200);
r = await call("POST", "/api/login", { email: "a@b.co", password: "longenough1" });
assert.equal(r.status, 401);
r = await call("GET", "/api/nope");
assert.equal(r.status, 404);
console.log("all API tests passed");
