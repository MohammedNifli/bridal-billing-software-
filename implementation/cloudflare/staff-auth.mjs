import { timingSafeEqual } from "node:crypto";

const cookieName = "boutique_session";
const sessionSeconds = 12 * 3600;
const passwordIterations = 600_000;
const encoder = new TextEncoder();

const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
const unhex = value => Uint8Array.from(value.match(/../g), pair => Number.parseInt(pair, 16));
const digest = async token => hex(await crypto.subtle.digest("SHA-256", encoder.encode(token)));

export async function issueStaffPassword() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const password = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return { password, passwordHash: `issued-sha256$${await digest(password)}` };
}

export async function passwordHash(password, salt = hex(crypto.getRandomValues(new Uint8Array(16)))) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2", hash: "SHA-256", iterations: passwordIterations, salt: unhex(salt),
  }, key, 256);
  return `pbkdf2-sha256$${salt}$${hex(bits)}`;
}

async function passwordMatches(password, stored) {
  const format = /^pbkdf2-sha256\$([a-f0-9]{32})\$([a-f0-9]{64})$/;
  const storedParts = format.exec(stored ?? "");
  const salt = storedParts?.[1] ?? "00000000000000000000000000000000";
  const computed = format.exec(await passwordHash(password, salt));
  const equal = timingSafeEqual(unhex(computed[2]), unhex(storedParts?.[2] ?? "0".repeat(64)));
  return Boolean(storedParts) && equal;
}

async function issuedPasswordMatches(password, stored) {
  // Hosted staff passwords are 32 random bytes issued by the deployment operator.
  // Human-chosen passwords must use the password KDF instead.
  const expected = /^issued-sha256\$([a-f0-9]{64})$/.exec(stored ?? "")?.[1];
  const actual = await digest(password);
  const equal = timingSafeEqual(unhex(actual), unhex(expected ?? "0".repeat(64)));
  return Boolean(expected) && /^[a-zA-Z0-9_-]{43}$/.test(password) && equal;
}

function sessionToken(request) {
  const cookie = request.headers.get("Cookie") ?? "";
  return /(?:^|;\s*)boutique_session=([0-9a-f]{64})(?=;|$)/.exec(cookie)?.[1];
}

export async function sessionStaff(request, db) {
  const token = sessionToken(request);
  if (!token) return null;
  return db.prepare(`
    SELECT s.id, s.email, s.full_name AS fullName, s.role
    FROM sessions x JOIN staff s ON s.id = x.staff_id
    WHERE x.token_hash = ? AND x.expires_at > ? AND s.is_active = 1
  `).bind(await digest(token), new Date().toISOString()).first();
}

export async function accessStaff(db, identity) {
  if (typeof identity?.email !== "string" || !identity.email) return null;
  return db.prepare(`SELECT id, email, full_name AS fullName, role FROM staff
    WHERE lower(email) = ? AND is_active = 1`).bind(identity.email.toLowerCase()).first();
}

const json = (body, status, cookie) => Response.json(body, {
  status,
  headers: { "Cache-Control": "no-store", ...(cookie ? { "Set-Cookie": cookie } : {}) },
});
const error = (message, status) => json({ error: { message } }, status);

function cookie(request, token, maxAge) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

export async function staffAuth(request, db, action, { loginLimit = null, hostedLogin = false, checkoutOnly = false, samplePassword = null } = {}) {
  if (action === "me" && request.method === "GET") {
    const staff = await sessionStaff(request, db);
    return staff ? json({ staff: checkoutOnly ? { ...staff, checkoutOnly } : staff }, 200) : error("Sign in to continue.", 401);
  }

  if (request.method !== "POST" || (action !== "login" && action !== "logout")) return error("Not found", 404);
  const origin = request.headers.get("Origin");
  if ((origin && origin !== new URL(request.url).origin) || request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return error("Open Boutique OS directly before signing in or out.", 403);
  }

  const oldToken = sessionToken(request);
  if (action === "logout") {
    if (oldToken) await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await digest(oldToken)).run();
    return json({ ok: true }, 200, cookie(request, "", 0));
  }

  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
    return error("Enter your email and password.", 400);
  }
  if (hostedLogin) {
    const limit = await loginLimit?.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unknown" });
    if (!limit?.success) return error("Too many sign-in attempts. Try again in one minute.", 429);
  }
  const data = await request.json().catch(() => null);
  if (typeof data?.email !== "string" || typeof data?.password !== "string" || !data.email.trim() ||
      data.email.length > 254 || !data.password || data.password.length > 256) {
    return error("Enter your email and password.", 400);
  }
  const staff = await db.prepare(`
    SELECT id, email, full_name AS fullName, role, password_hash FROM staff WHERE lower(email) = ? AND is_active = 1
  `).bind(data.email.trim().toLowerCase()).first();
  let matches = hostedLogin ? await issuedPasswordMatches(data.password, staff?.password_hash)
    : await passwordMatches(data.password, staff?.password_hash);
  if (hostedLogin && samplePassword && staff?.id === "cf-public-sample-counter" && staff.role === "counter") {
    const settings = await db.prepare("SELECT sample_mode FROM business_settings WHERE id = 1").first();
    matches = settings?.sample_mode === 1 &&
      timingSafeEqual(unhex(await digest(data.password)), unhex(await digest(samplePassword)));
  }
  if (!matches || !staff) {
    return error("Invalid email or password", 401);
  }

  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const expires = new Date(Date.now() + sessionSeconds * 1000).toISOString();
  const commands = [db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(new Date().toISOString())];
  if (oldToken) commands.push(db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await digest(oldToken)));
  commands.push(db.prepare("INSERT INTO sessions (token_hash, staff_id, expires_at) VALUES (?, ?, ?)")
    .bind(await digest(token), staff.id, expires));
  await db.batch(commands);
  return json({ staff: { id: staff.id, email: staff.email, fullName: staff.fullName, role: staff.role, ...(checkoutOnly ? {checkoutOnly} : {}) } }, 200, cookie(request, token, sessionSeconds));
}
