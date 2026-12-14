import fs from "fs";
import path from "path";
import { spawnSync } from "child_process";

// Runs every example that has an @@@EXPECTS@@@ block (exact stdout match)
// or an @@@PRINT@@@ block (must compile and run). @@@WARNS@@@ checks stderr. A file with `@@@FAILS@@@ text`
// passes only if it fails to compile or exits non-zero and prints the text. A clang error fails it,
// unless the text is about one. Each file is run with
// a time limit so a deadlock fails the test instead of hanging the suite.
// A file with @@@METAL@@@ is GPU code: `bud --metal` must print its @@@EXPECTS@@@ block (or fail, with @@@FAILS@@@).

const examplesDir = path.join(__dirname, "..", "examples");
const testsDir = path.join(__dirname, "..", "tests");
// shown and filtered as tests/... or examples/...
const name = (f: string) => path.relative(path.join(__dirname, ".."), f);
const dirs = [examplesDir, path.join(examplesDir, "libs"), testsDir, path.join(testsDir, "shouldfail"), path.join(testsDir, "memory"), path.join(testsDir, "hints")];
// `node dist/test.js memory` runs only the files whose path contains "memory"
const only = process.argv[2];
const files = dirs.flatMap(dir => fs.readdirSync(dir)
    .filter(f => f.endsWith(".bud"))
    .map(f => path.join(dir, f)))
    .filter(f => !only || name(f).includes(only));

// The whole suite takes minutes, so a person has to say yes. The answer is read from the terminal itself (/dev/tty),
// not stdin, so a pipe or here-string cannot answer for them, and without a terminal the run stops
if (!only) {
    let tty: number;
    try { tty = fs.openSync("/dev/tty", "r+"); }
    catch { console.error(`The whole suite (${files.length} files, several minutes) needs a person at a terminal to confirm. Run a subset instead: node dist/test.js <part of a path>`); process.exit(1); }
    fs.writeSync(tty, `Run the WHOLE suite (${files.length} files, several minutes)? A subset is usually enough: node dist/test.js <part of a path>. Type "yes" to run all: `);
    const byte = Buffer.alloc(1);
    let answer = "";
    while (true) {
        let n = 0;
        try { n = fs.readSync(tty, byte, 0, 1, null); } catch (e: any) { if (e.code === "EAGAIN") continue; }
        if (n === 0 || byte[0] === 10) break;
        answer += String.fromCharCode(byte[0]);
    }
    fs.closeSync(tty);
    if (answer.trim() !== "yes") { console.log("Not running the whole suite."); process.exit(0); }
}

const TIMEOUT_MS = 60_000;
const EXPECTS_START = "@@@EXPECTS@@@\n";
const EXPECTS_END = "@@@END@@@";
const PRINT_MARK = "@@@PRINT@@@";
const FAILS_MARK = "@@@FAILS@@@";
const FAILS_TEXT = /@@@FAILS@@@ (.+)/;
const HINTS_MARK = "@@@HINTS@@@";
const METAL_MARK = "@@@METAL@@@";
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
    const rel = name(file);
    const contents = fs.readFileSync(file, "utf8");
    const start = contents.indexOf(EXPECTS_START);
    const end = contents.indexOf(EXPECTS_END);
    const shouldPrint = contents.includes(PRINT_MARK);
    const shouldFail = contents.includes(FAILS_MARK);

    if (contents.includes(HINTS_MARK)) { checkHints(file, rel, contents); continue; }
    if (contents.includes(METAL_MARK)) { checkMetal(file, rel, contents, shouldFail); continue; }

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
        const wrong = res.status === 0 && !err.includes(": error:") ? "expected a compile or runtime failure, but it ran cleanly"
            : wrongFailure(contents, out + err);
        if (wrong) fail(rel, wrong, (out + err).trim());
        else {
            console.log(color.green(`[  PASS  ] ${rel} (fails as expected)`));
            counters.passed++;
        }
        continue;
    }
    if (res.status !== 0) { fail(rel, `exit code ${res.status}`, err.trim()); continue; }
    if (err.includes(": error:")) { fail(rel, "compiler error", err.trim()); continue; }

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

// why a failure is not the one the file asks for, if so
function wrongFailure(contents: string, output: string): string | undefined {
    const text = contents.match(FAILS_TEXT)?.[1].trim();
    if (!text) return "say what it should fail with: @@@FAILS@@@ text";
    const plain = output.replace(/\x1b\[[0-9;]*m/g, "");
    if (plain.includes("Compilation failed") && !text.includes("Compilation failed")) return "clang rejected the generated C++";
    if (!plain.includes(text)) return `failed without saying "${text}"`;
}

// Copy hints against the truth: each `// case X` line's hint must be what the program prints for
// `case X:` (it changes the value on one side and looks at the other), and unmarked lines have no hint
function checkHints(file: string, rel: string, contents: string) {
    const run = spawnSync(process.execPath, [path.join(__dirname, "cli.js"), "--run", file, "--sanitize"], { encoding: "utf8", timeout: TIMEOUT_MS });
    const check = spawnSync(process.execPath, [path.join(__dirname, "cli.js"), file, "--check"], { encoding: "utf8", timeout: TIMEOUT_MS });
    if (run.status !== 0) return fail(rel, "did not run", run.stderr);
    const actual = new Map([...run.stdout.matchAll(/^case (\w+): (copy|ref)$/gm)].map(m => [m[1], m[2]]));
    const marked = new Map(contents.split("\n").flatMap((l, i) => { const m = l.match(/\/\/ case (\w+)/); return m ? [[i + 1, m[1]]] : []; }));
    // hints on a parameter's declaration follow from its type alone, the call hints are what the cases check
    let hints: { line: number; kind: string }[] = [];
    try { hints = JSON.parse(check.stdout).filter((d: any) => d.severity === "hint" && d.file === file && d.def === undefined && d.kind !== "lock"); }
    catch { return fail(rel, "--check gave no JSON", check.stderr); }
    const wrong: string[] = [];
    for (const [line, name] of marked) {
        const got = hints.filter(h => h.line === line).map(h => h.kind).join(",") || "no hint";
        if (got !== actual.get(name)) wrong.push(`case ${name} (line ${line}): hint says ${got}, program ${actual.get(name) ?? "printed nothing"}`);
    }
    for (const h of hints) if (!marked.has(h.line)) wrong.push(`line ${h.line}: unexpected hint ${h.kind}`);
    // lock hints: a line marked `// locks a,b` takes exactly those, an unmarked line none
    if (contents.includes("// locks ")) {
        const all = JSON.parse(check.stdout).filter((d: any) => d.kind === "lock" && d.file === file);
        contents.split("\n").forEach((l, i) => {
            const want = l.match(/\/\/ locks ([\w,]+)/)?.[1] ?? "";
            const got = [...new Set(all.filter((d: any) => d.line === i + 1).map((d: any) => d.item))].sort().join(",");
            if (got !== want) wrong.push(`line ${i + 1}: locks '${got}', expected '${want}'`);
        });
    }
    if (wrong.length) return fail(rel, "hints differ from what is expected", wrong.join("\n"));
    console.log(color.green(`[  PASS  ] ${rel} (${marked.size} hints)`));
    counters.passed++;
}

function checkMetal(file: string, rel: string, contents: string, shouldFail: boolean) {
    const res = spawnSync(process.execPath, [path.join(__dirname, "cli.js"), file, "--metal"], { encoding: "utf8", timeout: TIMEOUT_MS });
    if (shouldFail) {
        const wrong = res.status === 0 ? "expected `--metal` to refuse it" : wrongFailure(contents, res.stdout + res.stderr);
        if (wrong) return fail(rel, wrong, res.stdout + res.stderr);
    } else {
        if (res.status !== 0) return fail(rel, "`--metal` failed", res.stderr);
        // the first two lines are the generated-file banner and the include
        const got = res.stdout.split("\n").slice(3).join("\n").trim();
        const expected = contents.slice(contents.indexOf(EXPECTS_START) + EXPECTS_START.length, contents.indexOf(EXPECTS_END)).trim();
        if (got !== expected) return fail(rel, "Metal output differs", `--- expected\n${expected}\n--- got\n${got}`);
    }
    console.log(color.green(`[  PASS  ] ${rel}`));
    counters.passed++;
}

// `--check` is what editors read: source from stdin, JSON out, nothing compiled
for (const [source, expected] of only ? [] : [["let x = 1\n", "1:type"], ["let x = 1\nprint(nope)\n", "1:type,2:error"]]) {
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
