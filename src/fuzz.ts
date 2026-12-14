import fs from "fs";
import path from "path";
import os from "os";
import { execFile } from "child_process";

// Changes the test programs at random and keeps every result the compiler crashes on, or that it accepts
// and clang rejects. Nothing built is run:  node dist/fuzz.js <folder for the finds> [mutants]
const [out, count = "500"] = process.argv.slice(2);
if (!out) { console.error("usage: node dist/fuzz.js <folder for the finds> [mutants]"); process.exit(1); }

const root = path.join(__dirname, "..");
const sources = ["examples", "tests", "tests/shouldfail"].flatMap(dir => fs.readdirSync(path.join(root, dir))
    .filter(f => f.endsWith(".bud")).map(f => fs.readFileSync(path.join(root, dir, f), "utf8")))
    // C++ of its own goes to clang unchecked (and cppFlagsFrom runs a program), imports are not next to the mutant
    .filter(s => !/\b(cpp\w*|declare|import)\b|@@@METAL/.test(s))
    .map(s => s.replace(/\/\*[\s\S]*?\*\//g, ""));

const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)];
const WORD = /"(?:\\.|[^"\\\n])*"|\b\w+\b|[-+*/%<>=!]=?|[?!.,:()\[\]{}]/g;
const VALUES = ['1', '"a"', 'true', 'None', '[1]', '1.5', 'print', 'await', 'break', 'return', 'x?', 'x!'];

function mutate(source: string): string {
    const lines = source.split("\n");
    const at = Math.floor(Math.random() * lines.length);
    const kind = Math.random();
    if (kind < 0.1) lines.splice(at, 1);
    else if (kind < 0.2) lines.splice(at, 0, lines[at]);
    else {
        const words = [...source.matchAll(WORD)];
        if (!words.length) return source;
        const word = pick(words);
        const by = kind < 0.3 ? "" : kind < 0.65 ? pick(words)[0] : pick(VALUES);
        return source.slice(0, word.index) + by + source.slice(word.index! + word[0].length);
    }
    return lines.join("\n");
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "floral-fuzz-"));
const cli = (args: string[]) => new Promise<string>(done => {
    execFile(process.execPath, [path.join(__dirname, "cli.js"), ...args], { cwd: dir, timeout: 60_000, maxBuffer: 1 << 26 },
        (_, stdout, stderr) => done(stdout + stderr));
});

let found = 0;
async function attempt(i: number) {
    const file = path.join(dir, `m${i}.bud`);
    fs.writeFileSync(file, mutate(pick(sources)));
    let result = await cli([file, "--check"]);
    if (!result.includes("Compiler crashed")) {
        if (result.includes('"severity":"error"')) return;
        result = await cli([file, "-o", path.join(dir, `m${i}.out`)]);
        if (!result.includes("Compilation failed")) return;
    }
    found++;
    fs.copyFileSync(file, path.join(out, `find${i}.bud`));
    fs.writeFileSync(path.join(out, `find${i}.txt`), result);
}

fs.mkdirSync(out, { recursive: true });
let next = 0;
Promise.all(Array.from({ length: os.cpus().length }, async () => {
    while (next < Number(count)) await attempt(next++);
})).then(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    console.log(`${found} of ${count} mutants are compiler bugs, in ${out}`);
});
