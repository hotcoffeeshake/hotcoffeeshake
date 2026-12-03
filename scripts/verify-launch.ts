import { request as httpRequest } from "node:http";
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = Number(process.env.VERIFY_PORT ?? 47241);
const base = process.env.BASE_URL ?? `http://127.0.0.1:${port}`;
const pages = ["/", "/pricing", "/privacy", "/terms", "/contact", "/how-it-works"];
const bots = [
  "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
  "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.2; +https://openai.com/gptbot",
];
const browserUa = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const results: { name: string; ok: boolean; detail: string }[] = [];
function check(name: string, ok: boolean, detail = ""): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

function configField(source: string, key: string): string {
  const match = source.match(new RegExp(`${key}:\\s*"([^"]*)"`));
  return match?.[1] ?? "";
}

let child: ChildProcess | null = null;
if (!process.env.BASE_URL) {
  const dir = mkdtempSync(join(tmpdir(), "skeleton-"));
  child = spawn(process.execPath, ["--experimental-strip-types", "scripts/dev.ts"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), DB_PATH: join(dir, "app.sqlite"), PAYMENT_MODE: "test" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout?.on("data", (chunk) => {
    logs += chunk.toString();
  });
  child.stderr?.on("data", (chunk) => {
    logs += chunk.toString();
  });
  const started = Date.now();
  let up = false;
  while (Date.now() - started < 15000) {
    try {
      const health = await fetch(`${base}/api/health`);
      if (health.ok) {
        up = true;
        break;
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  if (!up) {
    console.error(logs.slice(-2000));
    console.error("Server did not start.");
    child.kill();
    process.exit(1);
  }
}

try {
  const configSource = readFileSync(join(root, "site.config.ts"), "utf8");
  const domain = configField(configSource, "domain");
  const todoLines = configSource
    .split("\n")
    .map((line, index) => ({ line: line.trim(), number: index + 1 }))
    .filter((item) => item.line.includes("TODO"));
  check(
    "no leftover placeholders in site.config.ts",
    todoLines.length === 0,
    todoLines.length === 0 ? "" : todoLines.map((item) => `line ${item.number}`).join(", "),
  );

  const bodies = new Map<string, string>();
  for (const path of pages) {
    const response = await fetch(base + path);
    const text = await response.text();
    bodies.set(path, text);
    check(`GET ${path} is 200`, response.status === 200, `status ${response.status}`);
    check(`${path} has a canonical link`, text.includes('rel="canonical"'));
    check(`${path} does not print placeholder markers`, !text.includes("TODO"));
  }

  const home = bodies.get("/") ?? "";
  const footer = home.match(/<footer[\s\S]*?<\/footer>/)?.[0] ?? "";
  const hrefs = [...footer.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
  check("footer has links", hrefs.length >= 6, hrefs.join(" "));
  for (const href of hrefs) {
    if (href.startsWith("mailto:")) {
      check(`footer mailto ${href}`, href.length > "mailto:".length);
      continue;
    }
    const path = href.startsWith("http") ? new URL(href).pathname : href.split("#")[0] || "/";
    const response = await fetch(base + path);
    const text = await response.text();
    check(`footer ${href} returns 200`, response.status === 200 && text.includes("<footer"), `status ${response.status}`);
  }

  const toolAt = home.indexOf("<textarea");
  const later = home.indexOf("How a private order link works");
  check("tool is in the document before the lower links", toolAt > 0 && later > toolAt);

  if (!domain || domain === "TODO") {
    check("sitemap, robots, and canonical use the production domain", false, "domain in site.config.ts is still unset");
    check("no noindex on the production host", false, "no production domain is set, so every host is preview");
  } else {
    const sitemap = await (await fetch(`${base}/sitemap.xml`)).text();
    const robots = await (await fetch(`${base}/robots.txt`)).text();
    const prod = await fetchWithHost(`${base}/`, domain);
    const preview = await fetchWithHost(`${base}/`, "preview.invalid");
    check("sitemap uses the production domain", sitemap.includes(`https://${domain}/`));
    check("robots uses the production domain", robots.includes(`Sitemap: https://${domain}/sitemap.xml`));
    check("canonical uses the production domain", prod.text.includes(`href="https://${domain}/"`));
    check("no noindex on the production host", !prod.text.includes("noindex") && !prod.headers.get("x-robots-tag")?.includes("noindex"));
    check("preview host is noindex", preview.text.includes("noindex"));
  }

  const normal = await fetch(`${base}/`, { headers: { "user-agent": browserUa } });
  const normalHtml = await normal.text();
  for (const ua of bots) {
    const response = await fetch(`${base}/`, { headers: { "user-agent": ua } });
    const text = await response.text();
    const name = ua.includes("Googlebot") ? "Googlebot" : ua.includes("bingbot") ? "Bingbot" : "GPTBot";
    const full = response.status === 200 && text.includes("<textarea") && text.includes("What should this make?") && text.length > 500;
    check(`${name} receives the full HTML body`, full && text === normalHtml, `status ${response.status}, length ${text.length}`);
  }

  for (const provider of ["waffo", "paypal", "stripe"]) {
    const response = await fetch(`${base}/api/webhooks/${provider}`, { method: "POST", body: "{}" });
    check(`webhook /api/webhooks/${provider} is reachable`, response.status === 401, `status ${response.status}`);
  }

  const favicon = await fetch(`${base}/favicon.svg`);
  const og = await fetch(`${base}/og.png`);
  check("favicon.svg is served", favicon.status === 200 && (favicon.headers.get("content-type") ?? "").includes("svg"));
  check("og.png is served", og.status === 200 && (og.headers.get("content-type") ?? "").includes("png"));

  const health = await (await fetch(`${base}/api/health`)).json() as {
    paymentMode: string;
    livePayments: boolean;
    cardProvider: string;
    providers: string[];
    mockCheckout: boolean;
  };
  console.log("=".repeat(56));
  console.log(health.paymentMode === "live" ? "PAYMENT MODE: LIVE" : "PAYMENT MODE: TEST (no live charges)");
  console.log(`Live charges: ${health.livePayments ? "yes" : "no"}`);
  console.log(`Card provider: ${health.cardProvider}`);
  console.log(`Providers: ${health.providers.join(", ")}`);
  console.log(`Mock checkout: ${health.mockCheckout ? "on" : "off"}`);
  console.log("=".repeat(56));
  check("payment mode is explicit", health.paymentMode === "test" || health.paymentMode === "live", health.paymentMode);
} finally {
  child?.kill();
}

function fetchWithHost(url: string, host: string): Promise<{ status: number; headers: Headers; text: string }> {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: "GET",
        headers: { host },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () => {
          const headers = new Headers();
          for (const [key, value] of Object.entries(res.headers)) {
            if (typeof value === "string") headers.set(key, value);
            else if (Array.isArray(value)) headers.set(key, value.join(", "));
          }
          resolve({ status: res.statusCode ?? 0, headers, text: Buffer.concat(chunks).toString("utf8") });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

const failed = results.filter((item) => !item.ok).length;
console.log(`${results.length - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
