import { defineConfig } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The tests run their own hub on a spare port, with a throwaway copy of e2e/content,
// so they never touch the real pages. Tests find that folder in E2E_CONTENT (a git repository,
// like the real one, so pages have versions), and an empty projects folder (where connectors may
// read files) in E2E_PROJECTS.
// Every worker loads this file again: only the main process (no TEST_WORKER_INDEX) refills it.
//
// Sharing: Pagefellow also serves its sign-in's port (PUBLIC_PORT; Cloudflare Access), checking Access tokens against a
// signing key made here (E2E_ACCESS: `key.pem` to sign with, `certs.json` for Pagefellow); the person
// is owner@example.com. `e2e/access.ts` makes tokens, to visit as the person or as a guest.
//
// Each checkout tests on ports and in a temp folder of its own, worked out from where it is: so a worktree
// beside `dev` can run its tests while a deploy runs `dev`'s. E2E_PORT names another port (and the one after it).
const here = createHash("sha256").update(process.cwd()).digest().readUInt32BE(0);
const PORT = Number(process.env.E2E_PORT ?? 18000 + (here % 1000) * 2);
const PUBLIC_PORT = PORT + 1;
const temp = join(tmpdir(), `hub-e2e-${PORT}`);
const content = join(temp, "content");
const projects = join(temp, "projects");
const access = join(temp, "access");
const agentLogs = join(temp, "agent-logs"); // runs' logs (never the real ones)
const claude = join(temp, "claude.json"); // what the stand-in for Claude answers (recordings.spec.ts)
if (process.env.TEST_WORKER_INDEX === undefined) {
  rmSync(temp, { recursive: true, force: true });
  mkdirSync(temp, { recursive: true });
  cpSync("e2e/content", content, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: content, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Ada");
  git("config", "user.email", "ada@example.com");
  git("add", "-A");
  git("commit", "-q", "-m", "The test pages");
  mkdirSync(projects);
  mkdirSync(agentLogs);
  mkdirSync(access);
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  writeFileSync(join(access, "key.pem"), privateKey.export({ type: "pkcs8", format: "pem" }));
  writeFileSync(
    join(access, "certs.json"),
    JSON.stringify({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "e2e", alg: "RS256", use: "sig" }] }),
  );
}
process.env.E2E_CONTENT = content;
process.env.E2E_PROJECTS = projects;
process.env.E2E_ACCESS = access;
process.env.E2E_AGENT_LOGS = agentLogs;
process.env.E2E_CLAUDE = claude;
process.env.E2E_PUBLIC = `http://127.0.0.1:${PUBLIC_PORT}`;

const DEBIANS = "/usr/bin/chromium-headless-shell";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    // The system's own headless Chromium where it has one (Debian's package), or the one CHROMIUM names;
    // else Playwright's (`npx playwright install chromium`).
    launchOptions: { executablePath: process.env.CHROMIUM ?? (existsSync(DEBIANS) ? DEBIANS : undefined) },
    // The offline app's service worker keeps the whole frontend (~35 MB): not for every test, only
    // where it's what's tested (e2e/offline.spec.ts).
    serviceWorkers: "block",
  },
  webServer: {
    command: "uv run --project .. pagefellow",
    env: {
      PAGEFELLOW_PORT: String(PORT),
      PAGEFELLOW_CONTENT: content,
      PAGEFELLOW_PROJECTS: projects,
      PAGEFELLOW_PUBLIC_PORT: String(PUBLIC_PORT),
      PAGEFELLOW_SIGNIN: "cloudflare",
      PAGEFELLOW_ACCESS_TEAM: "e2e",
      PAGEFELLOW_ACCESS_AUD: "e2e",
      PAGEFELLOW_OWNER: "owner@example.com",
      PAGEFELLOW_ACCESS_CERTS: join(access, "certs.json"),
      PAGEFELLOW_AGENTS: "note", // comments can ask @agent; nothing runs what they ask
      PAGEFELLOW_AGENT_LOGS: agentLogs,
      PAGEFELLOW_SPEECH: "../tests/fake_speech.py", // recordings without the speech models: each sound is a "word"
      PAGEFELLOW_RECORDINGS: "notes/recordings", // not at the top: the drag tests need that as it is
      PAGEFELLOW_WRITE_UP: "../tests/fake_claude.py", // … and written up without Claude
      PAGEFELLOW_FAKE_CLAUDE: claude,
      PAGEFELLOW_CLOUDFLARE_TOKEN: "", // never the real guest group at Cloudflare (pagefellow.signin.cloudflare)
    },
    url: `http://127.0.0.1:${PORT}/api/info`,
    reuseExistingServer: false,
  },
});
