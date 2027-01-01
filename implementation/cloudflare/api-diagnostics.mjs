const recent = [];
const windowMs = 15 * 60 * 1000;
const maxEntries = 2000;
const staticSegments = new Set([
  "accounts", "activity", "adjust", "allocate", "auth", "audit", "availability", "balances", "cancel", "care",
  "catalogue", "complete", "confirm", "customers", "custom-orders", "dashboard", "deliver", "diagnostics",
  "documents", "dresses", "expenses", "export", "files", "finance", "health", "history", "inventory", "journals",
  "ledger", "login", "logout", "materials", "me", "movements", "notifications", "opening-stock", "overview",
  "payments", "pickup", "pieces", "print", "printer", "products", "purchases", "purchasing", "read", "register",
  "rentals", "reports", "reschedule", "reserve", "return", "reverse", "rules", "sales", "settings", "settle",
  "snooze", "staff", "suppliers", "test", "variants",
]);
const methods = new Set(["GET", "POST", "PATCH", "PUT", "DELETE", "HEAD", "OPTIONS"]);

function prune(now) {
  while (recent.length && recent[0].at <= now - windowMs) recent.shift();
}

export function recordApiRequest(method, path, status, durationMs) {
  const at = Date.now();
  prune(at);
  const route = `${methods.has(method) ? method : "OTHER"} /api/${path.slice(5).split("/")
    .map(segment => staticSegments.has(segment) ? segment : ":id").join("/")}`;
  recent.push({ at, route, status, durationMs });
  if (recent.length > maxEntries) recent.shift();
  if (status >= 400 || durationMs >= 1000) {
    console.info(JSON.stringify({ event: "api_request", route, status, durationMs }));
  }
}

export function diagnosticsSnapshot() {
  prune(Date.now());
  const routes = new Map();
  for (const { route, status, durationMs } of recent) {
    const stats = routes.get(route) ?? { route, requests: 0, rejected: 0, errors: 0, slow: 0 };
    stats.requests++;
    if (status >= 500) stats.errors++;
    else if (status >= 400) stats.rejected++;
    if (durationMs >= 1000) stats.slow++;
    routes.set(route, stats);
  }
  return { requests: recent.length, routes: [...routes.values()], scope: "worker_instance" };
}
