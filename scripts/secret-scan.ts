/**
 * Secret scan (M25-F08 / E10 evidence).
 *  1. Scans every git-tracked file for credential patterns.
 *  2. Scans the client bundle (.next/static) for the actual VALUES of the
 *     server-only secrets in the current environment. (Variable NAMES can
 *     legitimately appear: Better Auth's shared env getter references them
 *     and resolves to undefined in the browser.)
 * Exit code 1 on any finding. Values are never printed.
 */
import "dotenv/config";
import { execSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const PATTERNS: [string, RegExp][] = [
  ["private key block", /-----BEGIN (RSA |EC |OPENSSH |)PRIVATE KEY-----/],
  ["AWS access key", /AKIA[0-9A-Z]{16}/],
  ["GitHub token", /gh[pousr]_[A-Za-z0-9]{36,}/],
  ["Slack token", /xox[abpr]-[A-Za-z0-9-]{10,}/],
  ["Stripe live key", /sk_live_[A-Za-z0-9]{16,}/],
  ["Anthropic/OpenAI style key", /sk-(ant-)?[A-Za-z0-9_-]{32,}/],
  ["Postgres URL with password (non-placeholder)", /postgres(ql)?:\/\/[^:\s/]+:(?!change-me|tharaa_local_dev|password|\$\{)[^@\s]{6,}@/],
];

// Local synthetic placeholders that are allowed to appear in docs/tests.
const ALLOWED_FILES = new Set(["pnpm-lock.yaml"]);

let findings = 0;
const report = (where: string, what: string) => {
  findings++;
  console.error(`FINDING: ${what} in ${where}`);
};

const tracked = execSync("git ls-files", { encoding: "utf8" }).split("\n").filter(Boolean);
for (const file of tracked) {
  if (ALLOWED_FILES.has(file) || /\.(png|ico|jpg|woff2?)$/.test(file)) continue;
  if (/^\.env($|\.)/.test(path.basename(file)) && path.basename(file) !== ".env.example") report(file, "tracked .env file");
  const text = readFileSync(file, "utf8");
  for (const [name, re] of PATTERNS) if (re.test(text)) report(file, name);
}
console.log(`Scanned ${tracked.length} tracked files for credential patterns.`);

const staticDir = ".next/static";
if (existsSync(staticDir)) {
  const secrets = ["BETTER_AUTH_SECRET", "DATABASE_URL", "SEED_DEMO_PASSWORD"]
    .map((k) => [k, process.env[k]] as const)
    .filter(([, v]) => v && v.length >= 8);
  let scanned = 0;
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(js|css|json|html|txt|map)$/.test(name)) {
        scanned++;
        const text = readFileSync(p, "utf8");
        for (const [k, v] of secrets) if (text.includes(v!)) report(p, `value of ${k}`);
      }
    }
  };
  walk(staticDir);
  console.log(`Scanned ${scanned} client bundle files for ${secrets.length} live secret values.`);
} else {
  console.log("No .next/static build found; run `pnpm build` first to scan the client bundle.");
}

if (findings) {
  console.error(`${findings} finding(s).`);
  process.exit(1);
}
console.log("Secret scan: no findings.");
