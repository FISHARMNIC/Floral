import fs from "fs";
import path from "path";
import { spawnSync } from "child_process";

// Runs every example that has an @@@EXPECTS@@@ block (exact stdout match)
// or an @@@PRINT@@@ block (must compile and run). @@@WARNS@@@ checks stderr. A file with @@@FAILS@@@
// passes only if it fails to compile or exits non-zero. Each file is run with
// a time limit so a deadlock fails the test instead of hanging the suite.

const examplesDir = path.join(__dirname, "..", "examples");
const dirs = [examplesDir, path.join(examplesDir, "libs"), path.join(examplesDir, "tests"), path.join(examplesDir, "tests", "shouldfail")];
const files = dirs.flatMap(dir => fs.readdirSync(dir)
    .filter(f => f.endsWith(".bud"))
    .map(f => path.join(dir, f)));

const TIMEOUT_MS = 60_000;
const EXPECTS_START = "@@@EXPECTS@@@\n";
const EXPECTS_END = "@@@END@@@";
const PRINT_MARK = "@@@PRINT@@@";
const FAILS_MARK = "@@@FAILS@@@";
const WARNS_MARK = /@@@WARNS@@@ (.+)/g;

const color = {
    red: (s: string) => `\x1b[31m${s}\x1b[0m`,
    green: (s: string) => `\x1b[32m${s}\x1b[0m`,
    yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
};

const failures: string[] = [];
const counters = { passed: 0, printed: 0, skipped: 0 };

function fail(file: string, why: string, detail = "") {
    failures.push(file);
    console.log(color.red(`[  FAIL  ] ${file}: ${why}`));
    if (detail) console.log(detail);
}

for (const file of files) {
    const rel = path.relative(examplesDir, file);
    const contents = fs.readFileSync(file, "utf8");
    const start = contents.indexOf(EXPECTS_START);
    const end = contents.indexOf(EXPECTS_END);
    const shouldPrint = contents.includes(PRINT_MARK);
    const shouldFail = contents.includes(FAILS_MARK);

    if (start === -1 && !shouldPrint && !shouldFail) {
        console.log(color.yellow(`[  SKIP  ] ${rel}`));
        counters.skipped++;
        continue;
    }

    const res = spawnSync(process.execPath, [path.join(__dirname, "cli.js"), "--run", file, "--sanitize"], {
        encoding: "utf8",
        timeout: TIMEOUT_MS,
    });
    const timedOut = res.error !== undefined || res.signal !== null && res.status === null;
    const out = res.stdout ?? "";
    const err = res.stderr ?? "";

    if (shouldPrint) {
        console.log(`\n**RESULT OF ${rel}**\n${out}**END RESULT**\n`);
    }

    if (timedOut) { fail(rel, `timed out after ${TIMEOUT_MS / 1000}s (hang or deadlock)`); continue; }

    if (shouldFail) {
        if (res.status !== 0 || err.includes("┏━━")) {
            console.log(color.green(`[  PASS  ] ${rel} (fails as expected)`));
            counters.passed++;
        } else {
            fail(rel, "expected a compile or runtime failure, but it ran cleanly", out.trim());
        }
        continue;
    }
    if (res.status !== 0) { fail(rel, `exit code ${res.status}`, err.trim()); continue; }
    if (err.includes("┏━━")) { fail(rel, "compiler error", err.trim()); continue; }

    // each `@@@WARNS@@@ text` line must appear in stderr
    const missing = [...contents.matchAll(WARNS_MARK)].map(m => m[1]).filter(w => !err.includes(w));
    if (missing.length) { fail(rel, `missing warning: ${missing.join(", ")}`, err.trim()); continue; }

    if (start !== -1 && end !== -1) {
        const expected = contents.slice(start + EXPECTS_START.length, end);
        if (out !== expected) {
            fail(rel, "output differs", `GOT:\n${out}\nEXPECTED:\n${expected}`);
        } else {
            console.log(color.green(`[  PASS  ] ${rel}`));
            counters.passed++;
        }
    } else {
        counters.printed++;
    }
}

// `--check` is what editors read: source from stdin, JSON out, nothing compiled
for (const [source, expected] of [["let x = 1\n", ""], ["let x = 1\nprint(nope)\n", "2:error"]]) {
    const res = spawnSync(process.execPath, [path.join(__dirname, "cli.js"), path.join(examplesDir, "unsaved.bud"), "--check", "--stdin"], { input: source, encoding: "utf8", timeout: TIMEOUT_MS });
    let got = res.stdout;
    try { got = JSON.parse(res.stdout).map((d: any) => `${d.line}:${d.severity}`).join(); } catch { }
    if (got === expected) counters.passed++;
    else fail("--check", `expected "${expected}", got "${got}"`, res.stderr);
}

if (failures.length === 0) {
    console.log(color.green(`\nALL FILES OK: passed ${counters.passed}, printed ${counters.printed}, skipped ${counters.skipped}`));
} else {
    console.log(color.red(`\n${failures.length} FAILED: ${failures.join(", ")}`));
    process.exitCode = 1;
}
