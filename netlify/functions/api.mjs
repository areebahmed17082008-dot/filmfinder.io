// FilmFinder API: accounts + library sync + optional TMDB lookup.
// Runs as a Netlify Function (v2). Data lives in Netlify Blobs, so there is no
// database to set up. Everything under /api/* is routed here.
import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

export const config = { path: "/api/*" };

const DAY = 86400;
const TOKEN_TTL = 30 * DAY;
const MAX_BODY = 1_000_000;
const LIMITS = { diary: 5000, lists: 100, listItems: 500, watch: 500, del: 8000 };

/* ---------- small helpers ---------- */
const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
const fail = (status, error) => json({ error }, status);
const b64u = (b) => Buffer.from(b).toString("base64url");
const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");

let override = null;
export function useStoreForTests(fake) { override = fake; secretCache = null; }
function store() {
  return override || getStore({ name: "filmfinder", consistency: "strong" });
}

/* ---------- signing secret ---------- */
let secretCache = null;
async function secret() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 16) return process.env.JWT_SECRET;
  if (secretCache) return secretCache;
  const s = store();
  let v = await s.get("config:secret");
  if (!v) {
    const fresh = crypto.randomBytes(48).toString("hex");
    try { await s.set("config:secret", fresh, { onlyIfNew: true }); } catch { /* lost a race: re-read */ }
    v = (await s.get("config:secret")) || fresh;
  }
  secretCache = v;
  return v;
}

/* ---------- passwords + tokens ---------- */
function hashPassword(password, salt = crypto.randomBytes(16)) {
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return { salt: salt.toString("hex"), hash: hash.toString("hex") };
}
function checkPassword(password, rec) {
  const calc = crypto.scryptSync(password, Buffer.from(rec.salt, "hex"), 64, { N: 16384, r: 8, p: 1 });
  const want = Buffer.from(rec.hash, "hex");
  return calc.length === want.length && crypto.timingSafeEqual(calc, want);
}
async function sign(payload) {
  const head = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64u(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + TOKEN_TTL }));
  const sig = crypto.createHmac("sha256", await secret()).update(head + "." + body).digest("base64url");
  return head + "." + body + "." + sig;
}
async function verify(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  const good = crypto.createHmac("sha256", await secret()).update(parts[0] + "." + parts[1]).digest();
  let given;
  try { given = Buffer.from(parts[2], "base64url"); } catch { return null; }
  if (given.length !== good.length || !crypto.timingSafeEqual(given, good)) return null;
  try {
    const p = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return p.exp > Date.now() / 1000 ? p : null;
  } catch { return null; }
}
async function authed(req) {
  const h = req.headers.get("authorization") || "";
  const m = /^Bearer (.+)$/i.exec(h);
  return m ? verify(m[1]) : null;
}

/* ---------- brute-force guard (per function instance, best effort) ---------- */
const attempts = new Map();
function throttled(key) {
  const now = Date.now();
  const rec = attempts.get(key);
  if (!rec || now - rec.t > 15 * 60_000) { attempts.set(key, { n: 1, t: now }); return false; }
  rec.n++;
  return rec.n > 10;
}

/* ---------- library validation + merge ---------- */
const num = (v, lo, hi, d = 0) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const stamp = (v) => Math.round(num(v, 0, 4e12, 0));
const idStr = (v) => str(v, 60).replace(/[^\w.:-]/g, "");

function cleanItem(x) {
  if (!x || typeof x.title !== "string" || !x.title.trim()) return null;
  const y = Number(x.year);
  return {
    title: str(x.title, 90),
    year: Number.isFinite(y) && y > 1880 && y < 2100 ? Math.round(y) : null,
    type: x.type === "tv" ? "tv" : "movie",
    genres: Array.isArray(x.genres) ? x.genres.filter((g) => typeof g === "string").map((g) => str(g, 24)).filter(Boolean).slice(0, 3) : [],
    why: str(x.why, 220),
    match: Math.round(num(x.match, 50, 99, 70)),
  };
}
function cleanWatch(a) {
  return (Array.isArray(a) ? a : []).slice(0, LIMITS.watch).map((x) => {
    const it = cleanItem(x); if (!it) return null;
    const id = idStr(x.id); if (!id) return null;
    return { ...it, id, u: stamp(x.u) };
  }).filter(Boolean);
}
function cleanDiary(a) {
  return (Array.isArray(a) ? a : []).slice(0, LIMITS.diary).map((x) => {
    const it = cleanItem(x); const id = idStr(x && x.id); if (!it || !id) return null;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(x.date || "") ? x.date : "";
    return {
      id, title: it.title, year: it.year, type: it.type, genres: it.genres,
      rating: Math.round(num(x.rating, 0, 5, 0) * 2) / 2,
      liked: !!x.liked, rewatch: !!x.rewatch, review: str(x.review, 2000), date, u: stamp(x.u),
    };
  }).filter(Boolean);
}
function cleanLists(a) {
  return (Array.isArray(a) ? a : []).slice(0, LIMITS.lists).map((x) => {
    const id = idStr(x && x.id); const name = str(x && x.name, 80); if (!id || !name) return null;
    const items = (Array.isArray(x.items) ? x.items : []).slice(0, LIMITS.listItems).map(cleanItem).filter(Boolean);
    return { id, name, desc: str(x.desc, 300), items, u: stamp(x.u) };
  }).filter(Boolean);
}
function cleanDel(o) {
  const out = {};
  if (o && typeof o === "object") for (const [k, v] of Object.entries(o).slice(0, LIMITS.del)) { const id = idStr(k); if (id) out[id] = stamp(v); }
  return out;
}
export function cleanLibrary(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  return { diary: cleanDiary(r.diary), lists: cleanLists(r.lists), watch: cleanWatch(r.watch), del: cleanDel(r.del) };
}
function mergeById(a, b, del, cap) {
  const m = new Map();
  for (const x of [...a, ...b]) {
    const cur = m.get(x.id);
    if (!cur || x.u >= cur.u) m.set(x.id, x);
  }
  return [...m.values()].filter((x) => !(del[x.id] >= x.u && del[x.id] > 0)).sort((p, q) => q.u - p.u).slice(0, cap);
}
export function mergeLibraries(a, b) {
  const del = { ...a.del };
  for (const [k, v] of Object.entries(b.del)) del[k] = Math.max(del[k] || 0, v);
  const keep = Object.fromEntries(Object.entries(del).sort((p, q) => q[1] - p[1]).slice(0, LIMITS.del));
  return {
    diary: mergeById(a.diary, b.diary, keep, LIMITS.diary),
    lists: mergeById(a.lists, b.lists, keep, LIMITS.lists),
    watch: mergeById(a.watch, b.watch, keep, LIMITS.watch),
    del: keep,
  };
}
const emptyLib = () => ({ diary: [], lists: [], watch: [], del: {} });

/* ---------- optional TMDB lookup ---------- */
async function tmdb(url) {
  const key = process.env.TMDB_API_KEY;
  if (!key) return json({ enabled: false });
  const title = str(url.searchParams.get("title"), 90);
  if (!title) return fail(400, "title is required");
  const year = Number(url.searchParams.get("year")) || "";
  const tv = url.searchParams.get("type") === "tv";
  const q = new URLSearchParams({ query: title, include_adult: "false" });
  if (year) q.set(tv ? "first_air_date_year" : "year", String(year));
  const headers = key.length > 40 ? { Authorization: "Bearer " + key } : {};
  if (key.length <= 40) q.set("api_key", key);
  let res;
  try { res = await fetch("https://api.themoviedb.org/3/search/" + (tv ? "tv" : "movie") + "?" + q, { headers }); }
  catch { return json({ enabled: true, found: false }, 200); }
  if (!res.ok) return json({ enabled: true, found: false }, 200);
  const hit = ((await res.json()).results || [])[0];
  if (!hit) return json({ enabled: true, found: false }, 200, { "cache-control": "public, max-age=3600" });
  return json({
    enabled: true, found: true, id: hit.id,
    poster: hit.poster_path ? "https://image.tmdb.org/t/p/w342" + hit.poster_path : null,
    overview: str(hit.overview, 600),
    rating: hit.vote_average ? Math.round(hit.vote_average * 10) / 10 : null,
    link: "https://www.themoviedb.org/" + (tv ? "tv/" : "movie/") + hit.id,
  }, 200, { "cache-control": "public, max-age=86400" });
}

/* ---------- request handler ---------- */
async function readBody(req) {
  const len = Number(req.headers.get("content-length") || 0);
  if (len > MAX_BODY) throw Object.assign(new Error("too large"), { status: 413 });
  const text = await req.text();
  if (text.length > MAX_BODY) throw Object.assign(new Error("too large"), { status: 413 });
  try { return text ? JSON.parse(text) : {}; } catch { throw Object.assign(new Error("invalid JSON"), { status: 400 }); }
}
const userKey = (email) => "user:" + email;
const libKey = (id) => "lib:" + id;
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name });

export async function handle(req) {
  const url = new URL(req.url);
  const route = url.pathname.replace(/^\/api\/?/, "").replace(/\/$/, "");
  const ip = (req.headers.get("x-nf-client-connection-ip") || req.headers.get("x-forwarded-for") || "anon").split(",")[0].trim();
  try {
    if (route === "health") return json({ ok: true, tmdb: !!process.env.TMDB_API_KEY });
    if (route === "tmdb" && req.method === "GET") return await tmdb(url);

    if (route === "signup" && req.method === "POST") {
      if (throttled("signup:" + ip)) return fail(429, "Too many attempts. Try again later.");
      const b = await readBody(req);
      const email = str(b.email, 120).toLowerCase();
      const password = typeof b.password === "string" ? b.password : "";
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(400, "Enter a valid email address.");
      if (password.length < 8 || password.length > 200) return fail(400, "Password must be 8 to 200 characters.");
      const s = store();
      if (await s.get(userKey(email))) return fail(409, "An account with this email already exists.");
      const user = { id: crypto.randomUUID(), email, name: str(b.name, 40) || email.split("@")[0], ...hashPassword(password), createdAt: Date.now() };
      await s.setJSON(userKey(email), user);
      return json({ token: await sign({ sub: user.id, email }), user: publicUser(user) }, 201);
    }

    if (route === "login" && req.method === "POST") {
      if (throttled("login:" + ip)) return fail(429, "Too many attempts. Try again in a few minutes.");
      const b = await readBody(req);
      const email = str(b.email, 120).toLowerCase();
      const password = typeof b.password === "string" ? b.password.slice(0, 200) : "";
      const user = await store().get(userKey(email), { type: "json" });
      // Same error for unknown email and wrong password.
      if (!user || !checkPassword(password, user)) return fail(401, "Wrong email or password.");
      return json({ token: await sign({ sub: user.id, email }), user: publicUser(user) });
    }

    if (route === "me" && req.method === "GET") {
      const a = await authed(req); if (!a) return fail(401, "Please sign in.");
      const user = await store().get(userKey(a.email), { type: "json" });
      return user && user.id === a.sub ? json({ user: publicUser(user) }) : fail(401, "Please sign in.");
    }

    if (route === "library") {
      const a = await authed(req); if (!a) return fail(401, "Please sign in.");
      const s = store();
      const stored = (await s.get(libKey(a.sub), { type: "json" })) || emptyLib();
      if (req.method === "GET") return json({ library: cleanLibrary(stored) });
      if (req.method === "PUT") {
        const b = await readBody(req);
        const merged = mergeLibraries(cleanLibrary(stored), cleanLibrary(b.library));
        await s.setJSON(libKey(a.sub), merged);
        return json({ library: merged });
      }
    }

    if (route === "account" && req.method === "DELETE") {
      const a = await authed(req); if (!a) return fail(401, "Please sign in.");
      const s = store();
      await s.delete(libKey(a.sub));
      await s.delete(userKey(a.email));
      return json({ ok: true });
    }

    return fail(404, "Not found.");
  } catch (e) {
    if (e && e.status) return fail(e.status, e.message);
    console.error("api error", e);
    return fail(500, "Something went wrong.");
  }
}

export default async (req) => handle(req);
