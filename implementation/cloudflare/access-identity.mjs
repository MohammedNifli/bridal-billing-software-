import { createRemoteJWKSet, jwtVerify } from "jose";

let keySource;

export async function accessIdentity(request, env, ctx) {
  if (ctx?.access?.getIdentity) {
    const identity = await ctx.access.getIdentity();
    if (identity?.email) return identity;
  }

  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token || !env.ACCESS_ISSUER || !env.ACCESS_AUDIENCE) return null;
  if (keySource?.issuer !== env.ACCESS_ISSUER) {
    keySource = {
      issuer: env.ACCESS_ISSUER,
      keys: createRemoteJWKSet(new URL("/cdn-cgi/access/certs", env.ACCESS_ISSUER)),
    };
  }

  try {
    const { payload } = await jwtVerify(token, keySource.keys, {
      algorithms: ["RS256"],
      issuer: env.ACCESS_ISSUER,
      audience: env.ACCESS_AUDIENCE,
      requiredClaims: ["exp", "email"],
    });
    return typeof payload.email === "string" && payload.email ? { email: payload.email } : null;
  } catch {
    return null;
  }
}
