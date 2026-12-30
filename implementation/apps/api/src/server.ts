import { createApp } from "./app.js";
import { env } from "./shared/env.js";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const app = createApp();

const worker = process.env.RUN_NOTIFICATION_WORKER === "true"
  ? spawn(process.execPath, [fileURLToPath(new URL("./worker.js", import.meta.url))], { stdio: "inherit" })
  : null;
let stopping = false;
worker?.on("exit", code => {
  if (!stopping) {
    console.error(`[api] Notification worker stopped with status ${code}`);
    process.exit(1);
  }
});
const server = app.listen(env.API_PORT, env.API_HOST, () => {
  console.log(`[api] Boutique OS listening on ${env.API_HOST}:${env.API_PORT}`);
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stopping = true;
    worker?.kill(signal);
    server.close(() => process.exit(0));
  });
}
