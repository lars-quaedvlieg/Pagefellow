import { existsSync } from "node:fs";

const DEBIANS = "/usr/bin/chromium-headless-shell";

/**
 * The browser the tests run in: the one CHROMIUM names, or the system's own headless Chromium where it
 * has one (Debian's package); else undefined, which is Playwright's (`npx playwright install chromium`).
 * Tests that set `launchOptions` of their own must name it too: theirs replace the config's.
 */
export const BROWSER = process.env.CHROMIUM ?? (existsSync(DEBIANS) ? DEBIANS : undefined);
