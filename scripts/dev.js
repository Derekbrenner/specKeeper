/**
 * `npm run dev`: runs dev:server and dev:web together.
 * Ctrl+C stops both, and if either one exits the other is stopped too.
 */
import { spawn } from "node:child_process";

// Each script gets its own process group, so that stopping it also stops what npm started.
const children = ["dev:server", "dev:web"].map((script) =>
  spawn("npm", ["run", script], { stdio: ["ignore", "inherit", "inherit"], detached: true }),
);

let stopping = false;

/** @param {number} code */
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) {
    if (child.pid === undefined) continue;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      // The group has already exited.
    }
  }
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => stop(0));

for (const child of children) {
  child.on("error", (error) => {
    console.error(error.message);
    stop(1);
  });
  child.on("exit", (code) => stop(code ?? 1));
}
