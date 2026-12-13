import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";

// Benchmarks in tests/bench: each is built once (like `bud -o`), run RUNS times, and its output
// must match its @@@EXPECTS@@@ block. The runs go in rounds (all benchmarks, then all again), so a busy
// moment on the machine does not hit every run of one benchmark. The best time of each is appended as one line to bench.log, with the
// change from the previous line. Exits 1 if any benchmark fails to build or gives wrong output, so the
// pre-commit hook (.githooks/pre-commit) stops the commit. Slower times are logged, not failed.
// `node dist/bench.js particles` runs only the benchmarks whose name contains "particles", without logging.

const benchDir = path.join(__dirname, "..", "tests", "bench");
const logFile = path.join(benchDir, "bench.log");
const RUNS = 10;
const TIMEOUT_MS = 120_000;

const only = process.argv[2];
const names = fs.readdirSync(benchDir).filter(f => f.endsWith(".bud")).map(f => f.slice(0, -4)).sort()
    .filter(n => !only || n.includes(only));

const red = (s: string) => `\x1b[31m${s}\x1b[0m`;
const green = (s: string) => `\x1b[32m${s}\x1b[0m`;

// the previous logged time of each benchmark: `name 812ms` pairs on the last line
const lines = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean) : [];
const previous = new Map([...(lines.at(-1) ?? "").matchAll(/(\w+) (\d+)ms/g)].map(m => [m[1], Number(m[2])]));

const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), "floral-bench-"));
const results: string[] = [];
let failed = false;

type Bench = { name: string; binary: string; expected?: string; best: number; wrong: string };
const benches: Bench[] = [];

for (const name of names) {
    const file = path.join(benchDir, `${name}.bud`);
    const contents = fs.readFileSync(file, "utf8");
    const expected = contents.match(/@@@EXPECTS@@@\n([\s\S]*?)@@@END@@@/)?.[1];
    const binary = path.join(buildDir, name);

    const build = spawnSync(process.execPath, [path.join(__dirname, "cli.js"), file, "-o", binary], { encoding: "utf8", timeout: TIMEOUT_MS });
    if (build.status !== 0 || !fs.existsSync(binary)) {
        console.log(red(`[  FAIL  ] ${name}: did not build`));
        console.log(build.stderr.trim());
        failed = true;
        continue;
    }
    benches.push({ name, binary, expected, best: Infinity, wrong: "" });
}

for (let run = 0; run < RUNS; run++) {
    for (const bench of benches) {
        if (bench.wrong) continue;
        const start = process.hrtime.bigint();
        const res = spawnSync(bench.binary, [], { encoding: "utf8", timeout: TIMEOUT_MS });
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        if (res.status !== 0) bench.wrong = `exit code ${res.status}\n${res.stderr.trim()}`;
        else if (bench.expected !== undefined && res.stdout !== bench.expected) bench.wrong = `output differs\nGOT:\n${res.stdout}\nEXPECTED:\n${bench.expected}`;
        else bench.best = Math.min(bench.best, ms);
    }
}

for (const { name, best, wrong } of benches) {
    if (wrong) {
        console.log(red(`[  FAIL  ] ${name}: ${wrong}`));
        failed = true;
        continue;
    }

    const ms = Math.round(best);
    const before = previous.get(name);
    const change = before ? ` (was ${before}ms, ${ms >= before ? "+" : ""}${Math.round((ms - before) / before * 100)}%)` : "";
    console.log(green(`[  ${String(ms).padStart(5)}ms ] ${name}${change}`));
    results.push(`${name} ${ms}ms`);
}

fs.rmSync(buildDir, { recursive: true, force: true });

if (failed) {
    console.log(red("\nBenchmarks failed, nothing logged"));
    process.exit(1);
}
if (!only) {
    const git = (...args: string[]) => spawnSync("git", args, { encoding: "utf8", cwd: benchDir }).stdout.trim();
    const commit = git("rev-parse", "--short", "HEAD") || "no-git";
    const stamp = new Date().toLocaleString("sv-SE").slice(0, 16); // local time, as YYYY-MM-DD HH:MM
    // the commit the run builds on: the hook runs before the new commit exists
    fs.appendFileSync(logFile, `${stamp}  after ${commit}  ${results.join("  ")}\n`);
    console.log(`\nLogged to ${path.relative(process.cwd(), logFile)}`);
}
