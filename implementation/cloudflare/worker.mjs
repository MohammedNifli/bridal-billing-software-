import { listRentals, listSales, rentalAvailability } from "./billing-rental-reads.mjs";
import { accessStaff, sessionStaff, staffAuth } from "./staff-auth.mjs";
import { saveSampleCheckout } from "./sample-checkout.mjs";
import { checkoutLookup } from "./checkout-lookups.mjs";
import { accessIdentity } from "./access-identity.mjs";

const localHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

const json = (body, status = 200) => Response.json(body, {
  status,
  headers: { "Cache-Control": "no-store" },
});

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const hosted = env.HOSTED_SAMPLE_PREVIEW === "true";
    const local = !hosted && localHosts.has(url.hostname);
    if (!local && !hosted) {
      return json({ error: { message: "Not found" } }, 404);
    }

    try {
      const identity = hosted ? await accessIdentity(request, env, ctx) : null;
      if (hosted && !identity?.email) return json({ error: { message: "Sign in through Cloudflare Access." } }, 403);
      if (!local && url.pathname.startsWith("/__cloudflare/")) return json({ error: { message: "Not found" } }, 404);
      if (request.method === "GET" && url.pathname === "/health") {
        await env.DB.prepare("SELECT id FROM products LIMIT 1").first();
        await env.PRODUCT_PHOTOS.head("__migration-check__/health");
        return json({ status: "ok", mode: "local-migration", db: "connected", photos: "connected" });
      }

      if (request.method === "GET" && url.pathname === "/__cloudflare/sample-catalogue") {
        const { results: products } = await env.DB.prepare(
          `SELECT style_code, name, default_sale_paise, default_rental_paise, default_deposit_paise
           FROM products WHERE style_code LIKE 'CF-SAMPLE-%' ORDER BY style_code`,
        ).all();
        return json({ products });
      }

      if (request.method === "POST" && url.pathname === "/__cloudflare/photo-roundtrip") {
        const key = `__migration-check__/${crypto.randomUUID()}`;
        await env.PRODUCT_PHOTOS.put(key, samplePng, { httpMetadata: { contentType: "image/png" } });
        try {
          const photo = await env.PRODUCT_PHOTOS.get(key);
          if (!photo) throw new Error("Sample photo could not be read back");
          return new Response(await photo.arrayBuffer(), {
            headers: { "Content-Type": photo.httpMetadata.contentType, "Cache-Control": "no-store" },
          });
        } finally {
          await env.PRODUCT_PHOTOS.delete(key);
        }
      }

      const findStaff = () => hosted ? accessStaff(env.DB, identity) : sessionStaff(request, env.DB);
      if (url.pathname.startsWith("/api/auth/")) {
        const action = url.pathname.slice(10);
        if (local) return await staffAuth(request, env.DB, action);
        if (action === "logout" && request.method === "POST") return json({ ok: true, accessLogout: true });
        if (action === "me" && request.method === "GET") {
          const staff = await findStaff();
          return staff ? json({ staff }) : json({ error: { message: "Your Cloudflare email has no Boutique OS staff role." } }, 403);
        }
        return json({ error: { message: "Use your approved Cloudflare Access email to sign in." } }, 403);
      }

      if (/^\/api\/(sales|rentals|settings|customers|inventory|documents)(\/|$)/.test(url.pathname)) {
        const staff = await findStaff();
        if (!staff) return json({ error: { message: "Sign in to continue." } }, 401);
        if (staff.role !== "owner" && staff.role !== "counter" && url.pathname !== "/api/settings") {
          return json({ error: { message: "This staff role cannot use billing or rentals." } }, 403);
        }
        if (request.method === "POST" && ["/api/sales/confirm", "/api/rentals/reserve"].includes(url.pathname)) {
          return await saveSampleCheckout(request, env.DB, staff, url.pathname === "/api/sales/confirm");
        }
      }

      if (request.method === "GET") {
        if (url.pathname === "/api/sales") return json(await listSales(env.DB));
        if (url.pathname === "/api/rentals") return json(await listRentals(env.DB, url.searchParams.get("status") ?? ""));
        if (url.pathname === "/api/rentals/availability") {
          const [status, body] = await rentalAvailability(env.DB, url.searchParams);
          return json(body, status);
        }
        const lookup = await checkoutLookup(env.DB, url);
        if (lookup) return json(lookup);
      }

      if (env.ASSETS && !/^\/api(?:\/|$)/.test(url.pathname) && ["GET", "HEAD"].includes(request.method)) {
        return env.ASSETS.fetch(request);
      }

      return json({ error: { code: "MIGRATION_INCOMPLETE", message: "This Boutique OS operation is not connected in the local Worker yet." } }, 503);
    } catch (error) {
      console.error("Cloudflare migration check failed", error);
      return json({ error: { message: "The local migration check failed. Check the Worker log." } }, 503);
    }
  },
};

// A generated 1 × 1 PNG used to verify that image bytes survive a storage round trip.
const samplePng = Uint8Array.from(atob(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMo1rYDAAHxAN1JlUoaAAAAAElFTkSuQmCC",
), character => character.charCodeAt(0));
