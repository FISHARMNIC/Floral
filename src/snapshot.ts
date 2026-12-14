import fs from "fs";
import path from "path";
import os from "os";
import { execFile } from "child_process";

// What the compiler makes of every test and example: the generated C++, its messages and the --check JSON.
// Take one before and one after a refactor meant to change nothing, then `diff -r` the two folders:
//   node dist/snapshot.js <folder> [part of a path]
const [out, only] = process.argv.slice(2);
if (!out) { console.error("usage: node dist/snapshot.js <folder> [part of a path]"); process.exit(1); }

const root = path.join(__dirname, "..");
const dirs = ["examples", "examples/libs", "tests", "tests/shouldfail", "tests/memory", "tests/hints"];
const files = dirs.flatMap(dir => fs.readdirSync(path.join(root, dir)).filter(f => f.endsWith(".bud")).map(f => `${dir}/${f}`))
    .filter(f => !only || f.includes(only));

// a fixed folder, since messages name files relative to it
const work = path.join(os.tmpdir(), "floral-snapshot");
// stands in for clang++: only the front end is being looked at
fs.mkdirSync(path.join(work, "bin"), { recursive: true });
fs.writeFileSync(path.join(work, "bin", "clang++"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
const env = { ...process.env, PATH: `${path.join(work, "bin")}${path.delimiter}${process.env.PATH}`, TMPDIR: work };

const cli = (args: string[], cwd: string) => new Promise<string>(done => {
    execFile(process.execPath, [path.join(__dirname, "cli.js"), ...args], { cwd, env, timeout: 60_000, maxBuffer: 1 << 26 },
        (error, stdout, stderr) => done(`${stdout}${stderr}${error ? `exit ${error.code}\n` : ""}`));
});

async function snapshot(file: string) {
    const name = file.replace(/\//g, "_");
    const cwd = path.join(work, name);
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.mkdirSync(cwd, { recursive: true });
    const source = path.join(root, file);
    const metal = fs.readFileSync(source, "utf8").includes("@@@METAL@@@");
    const text = await cli([source, metal ? "--metal" : "--generate"], cwd)
        + await cli([source, "--check"], cwd);
    const generated = path.join(cwd, "generated.cppm");
    fs.writeFileSync(path.join(out, `${name}.txt`), text + (fs.existsSync(generated) ? fs.readFileSync(generated, "utf8") : ""));
    fs.rmSync(cwd, { recursive: true, force: true });
}

fs.mkdirSync(out, { recursive: true });
const queue = [...files];
Promise.all(Array.from({ length: os.cpus().length }, async () => {
    for (let file; (file = queue.shift());) await snapshot(file);
})).then(() => console.log(`${files.length} files into ${out}`));
