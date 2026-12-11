import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContext } from "@playwright/test";

const base64url = (data: string | Buffer) => Buffer.from(data).toString("base64url");

/** A token as Cloudflare Access would send it for `email` (signed with the tests' key: playwright.config.ts). */
export function accessToken(email: string): string {
  const key = createPrivateKey(readFileSync(join(process.env.E2E_ACCESS!, "key.pem")));
  const header = base64url(JSON.stringify({ alg: "RS256", kid: "e2e", typ: "JWT" }));
  const claims = { email, aud: ["e2e"], iss: "https://e2e.cloudflareaccess.com", exp: Math.floor(Date.now() / 1000) + 3600 };
  const body = base64url(JSON.stringify(claims));
  return `${header}.${body}.${base64url(sign("RSA-SHA256", Buffer.from(`${header}.${body}`), key))}`;
}

/** A browser visiting through the sign-in's port, signed in as `email`. */
export const visiting = (browser: Browser, email: string): Promise<BrowserContext> =>
  browser.newContext({ baseURL: process.env.E2E_PUBLIC, extraHTTPHeaders: { "Cf-Access-Jwt-Assertion": accessToken(email) } });
