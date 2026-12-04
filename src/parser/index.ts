import * as fs from 'fs';
import * as path from 'path';
import { daisyLangLexer, Class, Less, Type, Import, As, StringLiteral, Identifier } from './lexer';
import { cppName } from './cppNames';
import { parser } from './chevrotainParser';
import { CSTPrinter } from './cstPrinter';
import { DSError } from '../compiler/DSError';
import * as ast from './ast';
import { addEnds, activeSourceCode, setActiveSourceCode, ProcessedLine } from './indent';
import { session } from '../compiler/context';
import type { DTypes } from '../compiler/DTypes';

export class DaisyParser {
  // namespace: the C++ namespace of the module being parsed, empty for the main file
  parse(code: string, lineMap: number[] = [], namespace = ''): ast.Program {
    const toSourceLine = (line: number) => lineMap[line - 1] || undefined;
    const t = this.lex(code, toSourceLine);
    // modules are parsed first: this file needs to know the types they export
    const imports = this.loadImports(t, toSourceLine);
    const declared = (keyword: any) => t.filter((_, i) => t[i - 1]?.tokenType === keyword);
    const localTypes = new Set([...declared(Type), ...declared(Class)].map(x => x.image));
    parser.genericNames = new Set([...declared(Type), ...declared(Class)].filter(x => t[t.indexOf(x) + 1]?.tokenType === Less).map(x => x.image));
    for (const [alias, module] of imports) {
      for (const [name, type] of module?.types ?? []) {
        if (isGeneric(type)) parser.genericNames.add(`${alias}.${name}`);
      }
    }
    const cst = this.run(t, 'program', toSourceLine);
    return new CSTPrinter(lineMap, this, namespace, localTypes, imports).visit(cst) as ast.Program;
  }

  parseExpression(code: string, line?: number): any {
    return this.run(this.lex(code, () => line), 'expression', () => line).children;
  }

  // alias -> module, undefined for an import that closes a cycle
  private loadImports(t: any[], toSourceLine: (line: number) => number | undefined): Map<string, ast.Module | undefined> {
    const current = session.inputFileStack.getActive();
    if (!session.importCache.has(current)) session.importCache.set(current, undefined);

    const imports = new Map<string, ast.Module | undefined>();
    t.forEach((token, i) => {
      const [file, as, alias] = t.slice(i + 1, i + 4);
      if (token.tokenType !== Import || file?.tokenType !== StringLiteral || as?.tokenType !== As || alias?.tokenType !== Identifier) return;
      const name = file.image.slice(1, -1);
      const importPath = path.resolve(path.dirname(current), name.endsWith('.bud') ? name : name + '.bud');
      if (!session.importCache.has(importPath)) this.loadModule(importPath, toSourceLine(token.startLine));
      const module = session.importCache.get(importPath);
      if (imports.has(alias.image) && imports.get(alias.image) !== module) {
        throw new DSError(`'${alias.image}' already names another module`, toSourceLine(alias.startLine));
      }
      imports.set(alias.image, module);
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
      if (d.type === 'TypeDef') types.set(d.name.split('::').pop()!, { kind: 'struct', type: { name: d.name, properties: {} } });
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
