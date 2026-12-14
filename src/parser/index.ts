import * as fs from 'fs';
import * as path from 'path';
import { daisyLangLexer, Class, Less, Greater, Type, Import, As, StringLiteral, Identifier, Comma } from './lexer';
import { cppName, fromAlias } from './cppNames';
import { parser } from './chevrotainParser';
import { CSTPrinter } from './cstPrinter';
import { DSError } from '../compiler/DSError';
import * as ast from './ast';
import { addEnds, activeSourceCode, setActiveSourceCode, ProcessedLine } from './indent';
import { session } from '../compiler/context';
import { DTypes } from '../compiler/DTypes';

export class DaisyParser {
  // namespace: the C++ namespace of the module being parsed, empty for the main file
  parse(code: string, lineMap: number[] = [], namespace = ''): ast.Program {
    const toSourceLine = (line: number) => lineMap[line - 1] || undefined;
    const t = this.lex(code, toSourceLine);
    // modules are parsed first: this file needs to know the types they export
    const named = new Map<string, string>(); // imported name -> the alias of its module
    const imports = this.loadImports(t, toSourceLine, named);
    const declared = (keyword: any) => t.filter((_, i) => t[i - 1]?.tokenType === keyword);
    const localTypes = new Set([...declared(Type), ...declared(Class)].map(x => x.image));
    parser.genericNames = new Set([...declared(Type), ...declared(Class)].filter(x => t[t.indexOf(x) + 1]?.tokenType === Less).map(x => x.image));
    parser.genericNames.add("Channel");
    for (const [alias, module] of imports) {
      for (const [name, type] of module?.types ?? []) {
        if (isGeneric(type)) parser.genericNames.add(`${alias}.${name}`);
        if (isGeneric(type) && named.get(name) === alias) parser.genericNames.add(name);
      }
    }
    const cst = this.run(t, 'program', toSourceLine);
    return new CSTPrinter(lineMap, this, namespace, localTypes, imports, named).visit(cst) as ast.Program;
  }

  parseExpression(code: string, line?: number): any {
    return this.run(this.lex(code, () => line), 'expression', () => line).children;
  }

  // alias -> module, undefined for an import that closes a cycle
  private loadImports(t: any[], toSourceLine: (line: number) => number | undefined, named: Map<string, string>): Map<string, ast.Module | undefined> {
    const current = session.inputFileStack.getActive();
    if (!session.importCache.has(current)) session.importCache.set(current, undefined);

    const imports = new Map<string, ast.Module | undefined>();
    t.forEach((token, i) => {
      if (token.tokenType !== Import) return;
      // import <name> as x: three tokens where "file" is one. `import A, B from <name>` has the names first
      let at = i + 1;
      const names: any[] = [];
      while (t[at]?.tokenType === Identifier && t[at + 1]?.tokenType === Comma) { names.push(t[at]); at += 2; }
      if (t[at]?.tokenType === Identifier && t[at + 1]?.tokenType === Identifier) { names.push(t[at]); at += 2; }
      const lib = t[at]?.tokenType === Less && t[at + 1]?.tokenType === Identifier && t[at + 2]?.tokenType === Greater ? t[at + 1] : undefined;
      const file = lib ? undefined : t[at];
      if (!lib && file?.tokenType !== StringLiteral) return;
      let alias = t[lib ? at + 3 : at + 1]?.tokenType === As ? t[lib ? at + 4 : at + 2] : undefined;
      if (names.length) alias = { image: fromAlias(lib ? `<${lib.image}>` : file.image.slice(1, -1)), startLine: token.startLine };
      else if (alias?.tokenType !== Identifier) return;
      let importPath: string;
      if (lib) importPath = resolveLib(lib.image, toSourceLine(token.startLine));
      else {
        const name = file.image.slice(1, -1);
        importPath = path.resolve(path.dirname(current), name.endsWith('.bud') ? name : name + '.bud');
      }
      if (!session.importCache.has(importPath)) this.loadModule(importPath, toSourceLine(token.startLine));
      const module = session.importCache.get(importPath);
      if (imports.has(alias.image) && imports.get(alias.image) !== module) {
        throw new DSError(`'${alias.image}' already names another module`, toSourceLine(alias.startLine));
      }
      imports.set(alias.image, module);
      for (const n of names) named.set(n.image, alias.image);
      if (module) (session.aliases.get(current) ?? session.aliases.set(current, new Map()).get(current)!).set(module.cppNamespace, alias.image);
    });
    return imports;
  }

  private loadModule(importPath: string, line?: number): void {
    let contents: string;
    try {
      contents = fs.readFileSync(importPath, 'utf-8');
    }
    catch {
      throw new DSError(`Could not open file "${importPath}"`, line);
    }
    const cppNamespace = `bud_${path.basename(importPath, '.bud').replace(/[^a-zA-Z0-9]+/g, '_')}_${session.importCache.size}`;
    session.importCache.set(importPath, undefined);

    const importerLines = activeSourceCode;
    session.inputFileStack.enter(importPath);
    session.lineNumberStack.enter(1);
    const lines: ProcessedLine[] = addEnds(contents);
    const program = this.parse(lines.map(l => l.content).join('\n'), lines.map(l => l.lineNumber), cppNamespace);
    session.inputFileStack.exit();
    session.lineNumberStack.exit();
    setActiveSourceCode(importerLines);

    const types = new Map<string, DTypes.Type>();
    for (const stmt of program.statements) {
      if (stmt.type !== 'ExportDeclaration') continue;
      const d = stmt.declaration;
      if (d.type === 'ClassDef') types.set(d.name, d.classType);
      if (d.type === 'TypeDef') types.set(d.name.split('::').pop()!, d.alias ?? (d.cppName ? DTypes.resolve(d.name) : { kind: 'struct', type: { name: d.name, properties: {} } }));
    }
    session.importCache.set(importPath, { path: importPath, cppNamespace, program, lines, types });
  }

  private lex(code: string, toSourceLine: (line: number) => number | undefined): any[] {
    const lexResult = daisyLangLexer.tokenize(code);
    const lexError = lexResult.errors[0];
    if (lexError) {
      throw new DSError(lexError.message, toSourceLine(lexError.line ?? 1));
    }

    for (const token of lexResult.tokens) {
      if (token.tokenType === Identifier) token.image = cppName(token.image);
    }
    return lexResult.tokens;
  }

  private run(tokens: any[], rule: 'program' | 'expression', toSourceLine: (line: number) => number | undefined): any {
    parser.input = tokens;
    const cst = (parser as any)[rule]();

    const error = parser.errors[0];
    if (error) {
      const token: any = Number.isNaN(error.token.startLine) ? (error as any).previousToken : error.token;
      throw new DSError(`Syntax error: ${error.message.replace(/\s+/g, ' ')}`, toSourceLine(token?.startLine ?? 1));
    }
    return cst;
  }
}

function isGeneric(type: DTypes.Type): boolean {
  return type.kind === 'class' && !!type.type.typeParams;
}

// the libraries installed with bud (lib/ at the package root, next to dist/)
export const LIB_DIR = path.join(__dirname, '..', '..', 'lib');

// `import <name>`: name.bud or name/name.bud, first in the "libs" folders of the nearest .bconfig that has them
// (from the main file's folder up; one path or a list, relative to the .bconfig), then in LIB_DIR
export function resolveLib(name: string, line?: number): string {
  const folders = [...configLibs(line), LIB_DIR];
  for (const folder of folders) {
    for (const file of [`${name}.bud`, path.join(name, `${name}.bud`)]) {
      const found = path.join(folder, file);
      if (fs.existsSync(found)) return found;
    }
  }
  throw new DSError(`import <${name}>: no ${name}.bud or ${name}/${name}.bud in ${folders.join(', ')}`, line);
}

function configLibs(line?: number): string[] {
  for (let dir = path.dirname(session.mainFile); ; dir = path.dirname(dir)) {
    for (const config of fs.readdirSync(dir).filter(f => f.endsWith('.bconfig')).sort()) {
      let libs: unknown;
      try { libs = JSON.parse(fs.readFileSync(path.join(dir, config), 'utf-8')).libs; }
      catch (e) { throw new DSError(`${path.join(dir, config)} is not valid JSON`, line); }
      if (libs === undefined) continue;
      const folders = ([] as unknown[]).concat(libs);
      if (!folders.every(f => typeof f === 'string')) throw new DSError(`"libs" in ${path.join(dir, config)} must be a path or a list of paths`, line);
      return (folders as string[]).map(f => path.resolve(dir, f));
    }
    if (dir === path.dirname(dir)) return [];
  }
}
