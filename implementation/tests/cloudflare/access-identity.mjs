import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { accessIdentity } from "../../cloudflare/access-identity.mjs";

test("Access accepts signed assertions for this application and rejects other audiences", async context => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const key = { ...await exportJWK(publicKey), kid: "preview-test", alg: "RS256" };
  const server = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ keys: [key] }));
  }).listen(0, "127.0.0.1");
  context.after(() => server.close());
  await once(server, "listening");
  const env = { ACCESS_ISSUER: `http://127.0.0.1:${server.address().port}`, ACCESS_AUDIENCE: "boutique-preview" };
  const request = async audience => {
    const token = await new SignJWT({ email: "owner@example.invalid" })
      .setProtectedHeader({ alg: "RS256", kid: key.kid }).setIssuer(env.ACCESS_ISSUER)
      .setAudience(audience).setExpirationTime("1m").sign(privateKey);
    return new Request("https://preview.example", { headers: { "Cf-Access-Jwt-Assertion": token } });
  };
  assert.deepEqual(await accessIdentity(await request(env.ACCESS_AUDIENCE), env), { email: "owner@example.invalid" });
  assert.equal(await accessIdentity(await request("other-application"), env), null);
  assert.equal(await accessIdentity(new Request("https://preview.example", {
    headers: { "Cf-Access-Authenticated-User-Email": "owner@example.invalid" },
  }), env), null);
});
