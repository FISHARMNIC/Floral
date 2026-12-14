import { cppName, fromAlias, sourceName } from './cppNames';
import * as ast from './ast';
import { DTypes } from '../compiler/DTypes';
import { DSError } from '../compiler/DSError';
import { DaisyParser } from './index';
import { inOrder, Group } from './order';

const THIS = cppName('this');  // lexed names are already renamed for C++

// Every operation `exposes(...)` knows. T is the field's type, Item a list's item type.
// The editor reads this table (vscode-floral-highlight/gen-methods.js), so add new operations here
export const EXPOSE_OPS: Record<string, { on: ('any' | 'List' | 'String')[], read: boolean, signature: string, doc: string }> = {
  get: { on: ['any'], read: true, signature: '() -> T', doc: 'Returns a copy of the field.' },
  set: { on: ['any'], read: false, signature: '(T value)', doc: 'Replaces the field.' },
  update: { on: ['any'], read: false, signature: '(Function<T, T> fn)', doc: 'Replaces the field with `fn(old)`, in one step on a shared field.' },
  length: { on: ['List', 'String'], read: true, signature: '() -> Int', doc: 'The length of the list or string.' },
  push: { on: ['List'], read: false, signature: '(Item item)', doc: 'Adds an item at the end.' },
  pushFront: { on: ['List'], read: false, signature: '(Item item)', doc: 'Adds an item at the front.' },
};

// where the next `${` starts, `\${` being a literal one
function nextEmbed(content: string, from: number): number {
  const re = /\\[\s\S]|\$\{/g;
  re.lastIndex = from;
  for (let m; (m = re.exec(content));) if (m[0] === '${') return m.index;
  return -1;
}

// Whether every way through `ctor` assigns the field `name` before anything can look at it, for a field
// that would be a null object until then. `methods` are the class's own, which could read it
export function setsField(ctor: ast.FunctionDef, name: string, methods: Set<string>): boolean {
  const shadowed = ctor.params.some(p => p.name === name);
  const looks = (node: any): boolean => !!node && typeof node === 'object' && (node.type === 'ReturnStatement'
    || (node.type === 'Identifier' && (node.name === THIS || (node.name === name && (node.self || !shadowed))))
    || (node.type === 'FunctionCall' && methods.has(node.name))
    || Object.values(node).some(looks));
  const sets = (body: ast.Statement[]): boolean => {
    for (const statement of body) {
      const s: any = statement.type === 'ExpressionStatement' ? statement.expression : statement;
      if (s.type === 'AssignmentExpr' && s.target.type === 'Identifier' && s.target.name === name && (s.target.self || !shadowed)) return !looks(s.value);
      if (s.type === 'IfStatement' && s.elseBranch && ![s.condition, ...s.elifBranches.map((e: any) => e.condition)].some(looks)
        && [s.thenBranch, ...s.elifBranches.map((e: any) => e.body), s.elseBranch].every(sets)) return true;
      if (s.type === 'LockStatement' && sets(s.body)) return true;
      if (s.type === 'TryStatement' && sets(s.body) && sets(s.handler)) return true;
      if (looks(s)) return false;
    }
    return false;
  };
  return sets(ctor.body);
}

export class CSTPrinter {
  // classes seen so far, so type names resolve to them
  private classes = new Map<string, DTypes.Type>();
  private generics = new Map<string, DTypes.Type>();
  // type parameters of the generic class or type being visited
  private typeParams = new Map<string, DTypes.Type>();
  private embedded = false;
  // classes of a cycle, known before their declaration is read
  private ahead = new Map<string, DTypes.Type>();

  constructor(
    private lineMap: number[] = [], private parser?: DaisyParser,
    private namespace = '', private localTypes = new Set<string>(),
    private imports = new Map<string, ast.Module | undefined>(),
    private named = new Map<string, string>(),
  ) {
    for (const [alias, module] of imports) {
      for (const [name, type] of module?.types ?? []) {
        const generic = type.kind === 'class' && type.type.typeParams;
        (generic ? this.generics : this.classes).set(`${alias}.${name}`, type);
        if (this.named.get(name) === alias) (generic ? this.generics : this.classes).set(name, type);
      }
    }
  }

  // the name a type declared in this file has in C++
  private qualify(name: string, line?: number): string {
    if (this.localTypes.has(name)) return this.namespace ? `${this.namespace}::${name}` : name;
    for (const [alias, module] of this.imports) {
      if (module?.types.has(name) && this.named.get(name) !== alias) throw new DSError(`Type '${name}' belongs to module '${alias}', write ${alias}.${name}`, line);
    }
    return name;
  }

  // `Name` or `module.Name`
  private nameOf(children: any): string {
    const name = children.Identifier.map((x: any) => x.image).join('.');
    if (children.Dot && !this.classes.has(name) && !this.generics.has(name)) {
      const [alias, member] = name.split('.');
      throw new DSError(this.imports.get(alias) ? `Module '${alias}' does not export a type '${member}'` : `'${alias}' is not an imported module`, this.lineOf(children));
    }
    return name;
  }

  visit(cst: any): ast.Program {
    return { type: 'Program', statements: inOrder(cst.children.statement).flatMap(group => this.visitGroup(group)) };
  }

  // statements that use each other: their C++ names go first, so each can mention the others
  private visitGroup(group: Group): ast.Statement[] {
    if (group.length === 1) return this.visitStatement(group[0].cst.children);
    if (group.every(x => x.declared?.kind === 'type' && x.declared.cst.type)) {
      throw new DSError(`Type '${sourceName(group[0].declared!.name)}' cannot be made of itself`, this.lineOf(group[0].cst.children));
    }
    const structs: string[] = [];
    for (const { declared } of group) {
      if (!declared || declared.kind === 'function' || declared.cst.typeParamList || declared.cst.type) continue;
      structs.push(declared.name);
      if (declared.kind !== 'class') continue;
      const type: DTypes.Type = { kind: 'class', type: { name: this.qualify(declared.name), properties: {}, methods: {}, isUserClass: true } };
      this.ahead.set(declared.name, type);
      this.classes.set(declared.name, type);
    }
    const statements = group.flatMap(x => this.visitStatement(x.cst.children));
    const defs = statements.map(s => s.type === 'ExportDeclaration' ? s.declaration : s).filter((s): s is ast.FunctionDef => s.type === 'FunctionDef');
    // untyped parameters are only known from the calls, and overloads go in their order
    const functions = defs.filter(f => f.params.every(p => p.type) && defs.filter(g => g.name === f.name).length === 1);
    return [{ type: 'ForwardDecl', structs, functions }, ...statements];
  }

  // Source line of the first token under a node
  private lineOf(children: any): number | undefined {
    let first = Infinity;
    for (const element of Object.values(children).flat() as any[]) {
      const line = element?.startLine ?? element?.location?.startLine;
      if (line < first) first = line;
    }
    return this.lineMap[first - 1] || undefined;
  }

  private visitStatements(nodes: any[] = []): ast.Statement[] {
    return nodes.flatMap(node => this.visitStatement(node.children));
  }

  private visitBlock(blockNode: any): ast.Statement[] {
    return this.visitStatements(blockNode?.children?.statement);
  }

  private visitStatement(children: any): ast.Statement[] {
    const line = this.lineOf(children);
    const only = (key: string) => children[key]?.[0].children;
    if (children.importStatement)   return [this.visitImportStatement(only('importStatement'))];
    if (children.exportDeclaration) return [this.visitExportDeclaration(only('exportDeclaration'))];
    if (children.declareStatement)  return [this.visitDeclareStatement(only('declareStatement'))];
    if (children.typeDef)           return [this.visitTypeDef(only('typeDef'))];
    if (children.classDef)          return [this.visitClassDef(only('classDef'))];
    if (children.declaration)       return [this.visitDeclaration(only('declaration'))];
    if (children.functionDef)       return [this.visitFunctionDef(only('functionDef'))];
    if (children.whileStatement)    return [this.visitWhileStatement(only('whileStatement'))];
    if (children.repeatStatement)   return [this.visitRepeatStatement(only('repeatStatement'))];
    if (children.lockStatement) {
      const c = only('lockStatement');
      return [{ type: 'LockStatement', target: this.visitExpression(c.expression[0].children), body: this.visitBlock(c.block?.[0]), line }];
    }
    if (children.ifStatement)       return [this.visitIfStatement(only('ifStatement'))];
    if (children.tryStatement)      return [this.visitTryStatement(only('tryStatement'))];
    if (children.returnStatement)   return [this.visitReturnStatement(only('returnStatement'))];
    if (children.Break)             return [{ type: 'BreakStatement', line }];
    if (children.Continue)          return [{ type: 'ContinueStatement', line }];

    const expressions: ast.Expression[] = only('expressionStatement').expression.map((e: any) => this.visitExpression(e.children));
    if (expressions.length > 1) {
      if (expressions[0].type !== 'AwaitExpr') throw new DSError("A comma separated statement is only allowed with 'await a, b, c'", line);
      for (let i = 1; i < expressions.length; i++) {
        expressions[i] = { type: 'AwaitExpr', expression: expressions[i], line };
      }
    }
    return expressions.map(expression => ({ type: 'ExpressionStatement', expression, line }));
  }

  private visitImportStatement(children: any): ast.ImportStatement {
    const line = this.lineOf(children);
    const path = children.StringLiteral ? children.StringLiteral[0].image.slice(1, -1) : `<${children.lib[0].image}>`;
    const names: string[] | undefined = children.names?.map((x: any) => x.image);
    if (names && children.from[0].image !== 'from') throw new DSError(`Expected 'from' after the imported names`, line);
    if (names && children.alias) throw new DSError(`Write either 'import ${names.join(", ")} from ...' or 'import ... as name', not both`, line);
    if (!names && !children.alias) throw new DSError(`An import needs 'as name', or names to import: import A, B from ${path}`, line);
    const namespace = children.alias?.[0].image ?? fromAlias(path);
    return { type: 'ImportStatement', path, namespace, names, module: this.imports.get(namespace), line };
  }

  private visitExportDeclaration(children: any): ast.ExportDeclaration {
    const line = this.lineOf(children);
    let declaration: ast.ExportDeclaration['declaration'];
    if (children.functionDef)      declaration = this.visitFunctionDef(children.functionDef[0].children);
    else if (children.declaration) declaration = this.visitDeclaration(children.declaration[0].children);
    else if (children.typeDef) {
      declaration = this.visitTypeDef(children.typeDef[0].children);
      if (declaration.typeParams) throw new DSError(`Exporting generic types is not supported yet`, line);
    }
    else if (children.classDef)    declaration = this.visitClassDef(children.classDef[0].children);
    else if (children.declareStatement) declaration = this.visitDeclareStatement(children.declareStatement[0].children);
    else                           declaration = { type: 'Identifier', name: children.Identifier[0].image, line };
    return { type: 'ExportDeclaration', declaration, line };
  }

  private visitDeclareStatement(children: any): ast.DeclareStatement | ast.TypeDef {
    if (children.typeDef) {
      const def = this.visitTypeDef(children.typeDef[0].children);
      if (def.typeParams) throw new DSError(`A declared type cannot be generic`, def.line);
      if (def.alias) throw new DSError(`A declared type lists its fields, as in 'type Name = {Int x}'`, def.line);
      const cppName = children.StringLiteral?.[0].image.slice(1, -1) ?? def.name.split('::').pop()!;
      // known now, so the functions after it take and return it as a plain value
      const properties: DTypes.MarkedTypes = Object.fromEntries(def.fields.map(f => [f.name, f.fieldType]));
      DTypes.declare(def.name, { kind: 'struct', type: { name: def.name, properties }, pureCppClass: true });
      return { ...def, cppName };
    }
    const kind = children.Const ? 'const' : 'def';
    const name = children.Identifier[0].image;
    const target = children.StringLiteral?.[0].image.slice(1, -1) ?? name;
    const valueType = children.type ? this.getType(children.type[0].children) : DTypes.resolve('None');
    return { type: 'DeclareStatement', kind, name, target, valueType, params: this.visitParamList(children), line: this.lineOf(children) };
  }

  private visitParamList(children: any, inDef = false, allowUnsafe = inDef): ast.Param[] {
    return (children.paramList?.[0].children.param ?? []).map((p: any) => {
      if (p.children.expression && !inDef) throw new DSError(`Only 'def' parameters can have a default value`, this.lineOf(children));
      return {
        name: p.children.Identifier[0].image,
        type: p.children.type ? this.getType(p.children.type[0].children, false, allowUnsafe) : undefined,
        ...(p.children.expression && { default: this.visitExpression(p.children.expression[0].children) }),
      };
    });
  }

  private visitFunctionDef(children: any): ast.FunctionDef {
    const name = children.Identifier[0].image;
    const params = this.visitParamList(children, true);
    const returnType = children.type ? this.getType(children.type[0].children) : DTypes.resolve('None');
    const body = this.visitBlock(children.block?.[0]);
    return { type: 'FunctionDef', name, params, returnType, inferReturn: !children.type, body, line: this.lineOf(children) };
  }

  private visitDeclaration(children: any, inClass = false): ast.Declaration {
    if (children.Restricted) throw new DSError(`'restricted' was removed: use 'shared' (lock-free for Int, Float, Bool and Byte) or 'unsafe'`, this.lineOf(children));
    const kind = children.Let ? 'let' : children.Shared ? 'shared' : children.Unsafe ? 'unsafe' : 'const';
    const name = children.Identifier[0].image;
    const value = children.expression ? this.visitExpression(children.expression[0].children) : undefined;
    const varType = children.type ? this.getType(children.type[0].children) : undefined;
    const line = this.lineOf(children);
    let exposes: ast.Declaration['exposes'];
    if (children.exposesClause) {
      if (!inClass) throw new DSError(`'exposes' can only be used on a class field`, line);
      const ids = children.exposesClause[0].children.Identifier.map((t: any) => t.image);
      exposes = ids.filter((_: string, i: number) => i % 2 === 0).map((op: string, i: number) => ({ op, method: ids[i * 2 + 1] }));
    }
    return { type: 'Declaration', kind, name, value, varType, line, exposes };
  }

  // `exposes(get: getAge, update: updateAge)` becomes ordinary methods. On a shared field each one runs under the
  // field's lock, and `update` reads and writes in one `modify`, so `updateAge(f)` cannot lose a write like `setAge(getAge() + 1)`
  private exposedMethods(field: ast.Declaration): ast.FunctionDef[] {
    const line = field.line;
    const type = field.varType;
    if (!type) throw new DSError(`Field '${field.name}' needs an explicit type to use 'exposes'`, line);
    const { wrapType: _w, const: _c, unsafe: _u, ...plain } = type as any;
    const value: DTypes.Type = plain;
    const self: ast.Identifier = { type: 'Identifier', name: field.name, self: true, line };
    const param = (name: string): ast.Identifier => ({ type: 'Identifier', name, line });
    const none = DTypes.resolve('None');
    const method = (name: string, params: ast.Param[], returnType: DTypes.Type, body: ast.Statement): ast.FunctionDef =>
      ({ type: 'FunctionDef', name, params, returnType, body: [body], exposed: true, line });
    const assign = (v: ast.Expression): ast.Statement => ({ type: 'ExpressionStatement', expression: { type: 'AssignmentExpr', target: self, value: v, line }, line });
    const call = (m: string, arg: ast.Expression): ast.Statement => ({ type: 'ExpressionStatement', expression: { type: 'MethodCall', object: self, method: m, args: [arg], line }, line });

    const isString = DTypes.isPrimitive(value) && value.type === DTypes.Primitive.String;
    const fits = (o: string) => EXPOSE_OPS[o].on.some(k => k === 'any' || (k === 'List' && DTypes.isList(value)) || (k === 'String' && isString));
    const allowed = Object.keys(EXPOSE_OPS).filter(o => fits(o) && (field.kind !== 'const' || EXPOSE_OPS[o].read));
    return field.exposes!.map(({ op, method: name }) => {
      if (!Object.hasOwn(EXPOSE_OPS, op) || !allowed.includes(op)) {
        throw new DSError(`'${op}' cannot be exposed on ${field.kind === 'const' ? 'const ' : ''}field '${field.name}', use ${allowed.join(', ')}`, line);
      }
      switch (op) {
        case 'get': return method(name, [], value, { type: 'ReturnStatement', expression: self, line });
        case 'set': return method(name, [{ name: 'value', type: value }], none, assign(param('value')));
        case 'update': {
          const fn: DTypes.Type = { kind: 'function', type: { name: 'Function', params: [{ name: 'arg0', type: value }], returnType: value } };
          return method(name, [{ name: 'fn', type: fn }], none, assign({ type: 'FunctionCall', name: 'fn', args: [self], line }));
        }
        case 'length': return method(name, [], DTypes.resolve('Integer'), { type: 'ReturnStatement', expression: { type: 'MethodCall', object: self, method: 'length', args: [], line }, line });
        default: return method(name, [{ name: 'item', type: (value as Extract<DTypes.Type, { kind: 'list' }>).type.itemType }], none, call(op, param('item'))); // push, pushFront
      }
    });
  }

  private visitReturnStatement(children: any): ast.ReturnStatement {
    const expression = children.expression ? this.visitExpression(children.expression[0].children) : undefined;
    return { type: 'ReturnStatement', expression, line: this.lineOf(children) };
  }

  private visitTypeDef(children: any): ast.TypeDef {
    const name = children.Identifier[0].image;
    const typeParams = this.getTypeParams(name, children);
    if (children.type) {
      const line = this.lineOf(children);
      if (typeParams) throw new DSError(`A type alias cannot be generic yet`, line);
      const alias = this.getType(children.type[0].children);
      if (alias.wrapType === 'shared' || alias.unsafe || alias.const) throw new DSError(`'type ${name} = ...' names a type only, mark the variable shared, const or unsafe instead`, line);
      // known now, for the types written after it
      DTypes.declare(this.qualify(name), alias);
      return { type: 'TypeDef', name: this.qualify(name), alias, fields: [], line };
    }
    const props: DTypes.MarkedTypes = {};
    if (typeParams) this.declareGeneric(name, { kind: 'struct', type: { name: this.qualify(name), properties: props, typeParams } });
    const fields: ast.TypeField[] = children.typeField.map((field: any) => ({
      name: field.children.Identifier[0].image,
      fieldType: this.getType(field.children.type[0].children),
    }));
    for (const f of fields) props[f.name] = f.fieldType;
    if (typeParams) this.leaveGeneric(name);
    return { type: 'TypeDef', name: this.qualify(name), typeParams, fields, line: this.lineOf(children) };
  }

  private getTypeParams(name: string, children: any): DTypes.TypeParam[] | undefined {
    const typeParams: DTypes.TypeParam[] | undefined = children.typeParamList?.[0].children.typeParam.map((p: any) => ({
      name: p.children.Identifier[0].image,
      pack: !!p.children.Ellipsis,
    }));
    if (typeParams?.slice(0, -1).some(p => p.pack)) throw new DSError(`Only the last type parameter of '${name}' can be variadic`, this.lineOf(children));
    if (typeParams && new Set(typeParams.map(p => p.name)).size !== typeParams.length) throw new DSError(`Duplicate type parameter in '${name}'`, this.lineOf(children));
    return typeParams;
  }

  private declareGeneric(name: string, base: Extract<DTypes.Type, { kind: 'class' | 'struct' }>) {
    for (const p of base.type.typeParams!) this.typeParams.set(p.name, DTypes.typeParamRef(p));
    this.generics.set(name, base);
    // inside its own body the bare name means this instantiation
    this.classes.set(name, DTypes.instantiate(base, [...this.typeParams.values()]));
  }

  private leaveGeneric(name: string) {
    this.classes.delete(name);
    this.typeParams.clear();
  }

  // `class Dog extends Animal`: Animal, a non-generic class from this file
  private parentOf(name: string, typeParams: unknown, local: boolean, children: any): DTypes.Class | undefined {
    const word = children.Extends?.[0].image;
    if (!word) return undefined;
    const line = this.lineOf(children);
    if (word !== 'extends') throw new DSError(`Unexpected '${word}' after 'class ${name}', did you mean 'extends'?`, line);
    const parentName = children.Parent[0].image;
    const parent = this.classes.get(parentName);
    if (this.ahead.has(parentName)) throw new DSError(`'${name}' cannot extend '${parentName}', which uses '${name}' and is declared after it`, line);
    if (typeParams || this.generics.has(parentName)) throw new DSError(`Generic classes cannot extend or be extended yet`, line);
    if (!parent || parent.kind !== 'class' || !parent.type.isUserClass) throw new DSError(`'${parentName}' is not a class of this file, so '${name}' cannot extend it`, line);
    if (!!parent.type.local !== local) throw new DSError(`'${name}' and '${parentName}' must both be local or both not`, line);
    parent.type.hasChildren = true;
    return parent.type;
  }

  private visitClassDef(children: any): ast.ClassDef {
    const name = children.Identifier[0].image;
    const typeParams = this.getTypeParams(name, children);
    const prefix = children.Local?.[0].image;
    if (prefix && prefix !== 'local') throw new DSError(`Unexpected '${prefix}' before 'class'`, this.lineOf(children));
    const parent = this.parentOf(name, typeParams, !!prefix, children);
    const classType = (this.ahead.get(name) ?? { kind: 'class', type: { name: this.qualify(name), properties: {}, methods: {}, isUserClass: true } }) as Extract<DTypes.Type, { kind: 'class' }>;
    this.ahead.delete(name);
    Object.assign(classType.type, { typeParams, ...(prefix && { local: true }), ...(parent && { parent }) });
    if (typeParams) this.declareGeneric(name, classType);
    else this.classes.set(name, classType);
    const fields: ast.Declaration[] = (children.declaration ?? []).map((d: any) => this.visitDeclaration(d.children, true));
    const methods: ast.FunctionDef[] = (children.functionDef ?? []).map((f: any) => this.visitFunctionDef(f.children));
    const ctors = methods.filter(m => m.name === 'constructor');
    const names = new Set(methods.map(m => m.name));
    // a `shared T` field takes a class T only when no constructor can leave it empty
    for (const { kind, value, varType, name: field } of fields) {
      if (value || !varType?.typeParam || (kind !== 'shared' && varType.wrapType !== 'shared')) continue;
      if (ctors.length && ctors.every(ctor => setsField(ctor, field, names))) varType.typeParam.sharedSlot = true;
      else varType.typeParam.unsetSlot = `'${field}' in '${name}'`;
    }
    methods.push(...fields.filter(f => f.exposes).flatMap(f => this.exposedMethods(f)));
    if (typeParams) this.leaveGeneric(name);
    return { type: 'ClassDef', name, classType, fields, methods, line: this.lineOf(children) };
  }

  private visitWhileStatement(children: any): ast.WhileStatement {
    const c = children.ifCondition[0].children;
    const condition = this.visitExpression(c.expression[0].children);
    const body = this.visitBlock(children.block?.[0]);
    return { type: 'WhileStatement', condition, ...this.binding(c), body, line: this.lineOf(children) };
  }

  // the `let n =` / `const n =` of a condition
  private binding(c: any) {
    return c.Identifier && { binding: c.Identifier[0].image, ...(c.Const && { constant: true }) };
  }

  private visitRepeatStatement(children: any): ast.RepeatStatement | ast.ForOfStatement {
    if (!children.Let) {
      const [item, of] = children.Identifier;
      if (of.image !== 'of') throw new DSError(`A repeat is 'repeat(let i = start, n)' or 'repeat(item of list)'`, this.lineOf(children));
      const list = this.visitExpression(children.expression[0].children);
      return { type: 'ForOfStatement', item: item.image, list, body: this.visitBlock(children.block?.[0]), line: this.lineOf(children) };
    }
    const counter = children.Identifier[0].image;
    const expressions = children.expression.map((e: any) => this.visitExpression(e.children));
    const start = expressions.shift();
    const body = this.visitBlock(children.block?.[0]);
    return { type: 'RepeatStatement', counter, start, times: expressions[0], body, line: this.lineOf(children) };
  }

  private visitIfStatement(children: any): ast.IfStatement {
    const branch = (i: number) => {
      const c = children.ifCondition[i].children;
      return { condition: this.visitExpression(c.expression[0].children), ...this.binding(c) };
    };
    const thenBranch = this.visitBlock(children.block?.[0]);
    const elifBranches: ast.ElifBranch[] = (children.Elif ?? []).map((_: any, i: number) => ({
      ...branch(i + 1),
      body: this.visitBlock(children.block?.[i + 1]),
    }));
    const elseBranch = children.Else ? this.visitBlock(children.block?.[elifBranches.length + 1]) : undefined;
    return { type: 'IfStatement', ...branch(0), thenBranch, elifBranches, elseBranch, line: this.lineOf(children) };
  }

  private visitTryStatement(children: any): ast.TryStatement {
    return {
      type: 'TryStatement',
      body: this.visitBlock(children.block[0]),
      errorName: children.Identifier[0].image,
      handler: this.visitBlock(children.block[1]),
      line: this.lineOf(children),
    };
  }

  private foldBinaryExpr(
    children: any,
    childKey: string,
    visitChild: (c: any) => ast.Expression,
    opKeys: string[]
  ): ast.Expression {
    const line = this.lineOf(children);
    const ops = opKeys.flatMap(key => children[key] ?? []).sort((a: any, b: any) => a.startOffset - b.startOffset);

    let expr = visitChild(children[childKey][0].children);
    ops.forEach((op: any, i: number) => {
      const right = visitChild(children[childKey][i + 1].children);
      expr = { type: 'BinaryOp', left: expr, op: op.image, right, line };
    });
    return expr;
  }

  visitExpression(children: any): ast.Expression {
    return this.visitAssignmentExpr(children.assignmentExpr[0].children);
  }

  private visitConditionalExpr(children: any): ast.Expression {
    const then = this.visitLogicalOrExpr(children.logicalOrExpr[0].children);
    if (!children.If) return then;
    const condition = this.visitLogicalOrExpr(children.logicalOrExpr[1].children);
    const otherwise = this.visitConditionalExpr(children.conditionalExpr[0].children);
    return { type: 'TernaryExpr', condition, then, otherwise, line: this.lineOf(children) };
  }

  private visitAssignmentExpr(children: any): ast.Expression {
    const expr = this.visitConditionalExpr(children.conditionalExpr[0].children);
    if (!children.Equals && !children.PlusEquals) return expr;

    const line = this.lineOf(children);
    if (expr.type !== 'Identifier' && expr.type !== 'IndexAccess' && expr.type !== 'FieldAccess') {
      throw new DSError("Assignment target must be an identifier, index, or field access", line);
    }
    const right = this.visitConditionalExpr(children.conditionalExpr[1].children);
    // `a += b` is `a = a + b`, so a shared `a` is still updated under one lock
    // shortcut: an index in the target is evaluated twice (`l[f()] += 1` calls f twice), cache it if that matters
    const value: ast.Expression = children.PlusEquals ? { type: 'BinaryOp', left: expr, op: '+', right, line } : right;
    return { type: 'AssignmentExpr', target: expr, value, line };
  }

  private visitLogicalOrExpr(children: any): ast.Expression {
    return this.foldBinaryExpr(children, 'logicalAndExpr', c => this.visitLogicalAndExpr(c), ['OrOr']);
  }

  private visitLogicalAndExpr(children: any): ast.Expression {
    return this.foldBinaryExpr(children, 'comparisonExpr', c => this.visitComparisonExpr(c), ['AndAnd']);
  }

  private visitComparisonExpr(children: any): ast.Expression {
    const value = this.foldBinaryExpr(children, 'addExpr', c => this.visitAddExpr(c),
      ['EqualEqual', 'NotEqual', 'LessEqual', 'GreaterEqual', 'Less', 'Greater']);
    if (!children.Is) return value;
    return { type: 'IsExpr', expression: value, varType: this.getType(children.type[0].children), line: this.lineOf(children) };
  }

  private visitAddExpr(children: any): ast.Expression {
    return this.foldBinaryExpr(children, 'mulExpr', c => this.visitMulExpr(c), ['Plus', 'Minus']);
  }

  private visitMulExpr(children: any): ast.Expression {
    return this.foldBinaryExpr(children, 'unaryExpr', c => this.visitUnaryExpr(c), ['Star', 'Slash', 'Percent']);
  }

  private visitArgList(argList: any): ast.Expression[] {
    return (argList?.[0].children.argument ?? []).map((a: any): ast.Expression => {
      const value = this.visitExpression(a.children.expression[0].children);
      return a.children.Identifier ? { type: 'NamedArg', name: a.children.Identifier[0].image, value, line: value.line } : value;
    });
  }

  private visitUnaryExpr(children: any): ast.Expression {
    const line = this.lineOf(children);
    if (children.powerExpr) return this.visitPowerExpr(children.powerExpr[0].children);
    const expression = this.visitUnaryExpr(children.unaryExpr[0].children);
    const type = children.Identifier ? 'VoidExpr' : children.Spawn ? 'SpawnExpr' : children.Await ? 'AwaitExpr' : children.Bang ? 'NotExpr' : 'NegExpr';
    return { type, expression, line };
  }

  private visitPowerExpr(children: any): ast.Expression {
    const base = this.visitPostfixExpr(children.postfixExpr[0].children);
    if (!children.Power) return base;
    return { type: 'BinaryOp', left: base, op: '**', right: this.visitUnaryExpr(children.unaryExpr[0].children), line: this.lineOf(children) };
  }

  private visitPostfixExpr(children: any): ast.Expression {
    const line = this.lineOf(children);
    let expr = this.visitPrimary(children.primary[0].children);

    for (const { children: suffix } of children.suffix ?? []) {
      if (suffix.LBracket) {
        expr = { type: 'IndexAccess', object: expr, index: this.visitExpression(suffix.expression[0].children), line };
      } else if (suffix.Dot) {
        const name = (suffix.Identifier ?? suffix.String ?? suffix.Int ?? suffix.Boolean ?? suffix.Float)[0].image;
        // `this.x` names the class's own field x, even where a parameter x hides it
        if (expr.type === 'Identifier' && expr.name === THIS && !expr.self) expr = { type: 'Identifier', name, line, self: true };
        else expr = { type: 'FieldAccess', object: expr, field: name, line };
      } else if (suffix.QuestionDot) {
        expr = { type: 'OptionalCall', object: expr, method: suffix.Identifier?.[0].image, args: this.visitArgList(suffix.argList), line };
      } else if (suffix.Question) {
        expr = { type: 'MethodCall', object: expr, method: 'hasValue', args: [], line };
      } else if (suffix.Bang) {
        // the name goes into the error thrown when it is empty
        const label = expr.type === 'Identifier' ? expr.name : expr.type === 'FieldAccess' ? expr.field : 'value';
        expr = { type: 'MethodCall', object: expr, method: 'get', args: [{ type: 'StringLiteral', value: label, line }], line };
      } else {
        const args = this.visitArgList(suffix.argList);
        if (expr.type === 'Identifier' && this.generics.has(expr.name)) throw new DSError(`Generic class '${expr.name}' needs type arguments: ${expr.name}<...>(...)`, line);
        if (expr.type === 'Identifier')       expr = { type: 'FunctionCall', name: expr.name, args, line, self: expr.self };
        else if (expr.type === 'FieldAccess') expr = { type: 'MethodCall', object: expr.object, method: expr.field, args, line };
        else                                  expr = { type: 'ExprCall', callee: expr, args, line };
      }
    }

    return expr;
  }

  private visitPrimary(children: any): ast.Expression {
    const line = this.lineOf(children);
    if (children.Identifier)     return { type: 'Identifier', name: children.Identifier[0].image, line, column: this.embedded ? undefined : children.Identifier[0].startColumn - 1 };
    if (children.IntegerLiteral) return { type: 'IntegerLiteral', value: children.IntegerLiteral[0].image, line };
    if (children.FloatLiteral)   return { type: 'FloatLiteral', value: children.FloatLiteral[0].image.replace(/f$/, ''), line };
    if (children.StringLiteral) {
      const content = children.StringLiteral[0].image.slice(1, -1);
      if (nextEmbed(content, 0) !== -1) return this.visitInterpolatedString(content, line);
      return { type: 'StringLiteral', value: content, line };
    }
    if (children.True)          return { type: 'BooleanLiteral', value: true, line };
    if (children.False)         return { type: 'BooleanLiteral', value: false, line };
    if (children.None)          return { type: 'NoneExpr', line };
    if (children.Integer || children.Int) return { type: 'TypeRef', name: 'Integer', line };
    if (children.Float)         return { type: 'TypeRef', name: 'Float', line };
    if (children.Boolean)       return { type: 'TypeRef', name: 'Bool', line };
    if (children.String)        return { type: 'TypeRef', name: 'String', line };
    if (children.lambda)        return this.visitLambda(children.lambda[0].children);
    if (children.listLiteral)   return this.visitListLiteral(children.listLiteral[0].children);
    if (children.structLiteral) return this.visitStructLiteral(children.structLiteral[0].children);
    if (children.genericNew) {
      const gen = children.genericNew[0].children;
      const name = this.nameOf(gen);
      // the one builtin generic that is constructed by name
      const instance = name === 'Channel' && !this.generics.has(name)
        ? this.getSingleType({ Identifier: gen.Identifier, type: gen.type })
        : this.instance(name, gen.type, line);
      if (!!gen.LBrace !== (instance.kind === 'struct')) throw new DSError(instance.kind === 'struct' ? `'${name}' is a type, create it with ${name}<...>{...}` : `'${name}' is a class, construct it with ${name}<...>(...)`, line);
      if (gen.LBrace) return { type: 'StructLiteral', structName: name, instance, fields: this.structFields(gen), line };
      const args = this.visitArgList(gen.argList);
      return { type: 'FunctionCall', name, args, instance, line };
    }
    if (children.genList) {
      const gen = children.genList[0].children;
      return { type: 'GenList', itemType: this.getType(gen.type[0].children), size: this.visitExpression(gen.expression[0].children), line };
    }
    return { type: 'GroupExpr', expression: this.visitExpression(children.expression[0].children), line };
  }

  private visitListLiteral(children: any): ast.ListLiteral {
    const elements = (children.expression || []).map((e: any) => this.visitExpression(e.children));
    return { type: 'ListLiteral', elements, line: this.lineOf(children) };
  }

  private visitStructLiteral(children: any): ast.StructLiteral {
    const name = this.nameOf(children);
    if (this.generics.has(name)) throw new DSError(`Generic type '${name}' needs type arguments: ${name}<...>{...}`, this.lineOf(children));
    const structName = children.Dot || this.named.has(name) ? (this.classes.get(name) as any).type.name : this.qualify(name, this.lineOf(children));
    return { type: 'StructLiteral', structName, fields: this.structFields(children), line: this.lineOf(children) };
  }

  private structFields(children: any) {
    return (children.structField || []).map((f: any) => {
      const id = f.children.Identifier[0];
      // `{text}` is `{text: text}`
      return {
        name: id.image,
        value: f.children.expression ? this.visitExpression(f.children.expression[0].children)
          : { type: 'Identifier', name: id.image, line: this.lineOf(f.children), column: this.embedded ? undefined : id.startColumn - 1 },
      };
    });
  }

  // Splits "hello ${name} world ${x + 1}" into alternating strings and parsed expressions.
  private visitInterpolatedString(content: string, line?: number): ast.InterpolatedString {
    const parts: Array<string | ast.Expression> = [];
    let last = 0;
    for (let start = nextEmbed(content, 0), end; start !== -1 && (end = closingBrace(content, start + 2)) !== -1; start = nextEmbed(content, last)) {
      if (start > last) parts.push(content.slice(last, start));
      parts.push(this.parseEmbedded(content.slice(start + 2, end), line));
      last = end + 1;
    }
    if (last < content.length) parts.push(content.slice(last));
    return { type: 'InterpolatedString', parts, line };
  }

  // parsed by this printer, so the file's types, imports and namespace resolve inside `${...}` too
  private parseEmbedded(code: string, line?: number): ast.Expression {
    if (!code.trim()) throw new DSError("Empty '${}' in a string: put a value inside it", line);
    const lineMap = this.lineMap;
    const cst = this.parser!.parseExpression(code, line);
    this.lineMap = [line!];
    this.embedded = true; // its columns are inside the string
    const expression = this.visitExpression(cst);
    this.embedded = false;
    this.lineMap = lineMap;
    return expression;
  }

  private visitLambda(children: any): ast.LambdaExpr {
    const params = this.visitParamList(children, false, true);
    const returnType = children.type ? this.getType(children.type[0].children) : undefined;
    const body = this.visitExpression(children.expression[0].children);
    return { type: 'LambdaExpr', params, body, returnType, line: this.lineOf(children) };
  }

  // `...Pack` is only valid as the last entry of a Function's parameters or of a generic class's arguments
  private typeList(nodes: any[]): DTypes.Type[] {
    return nodes.map((t, i) => this.getType(t.children, i === nodes.length - 1));
  }

  private instance(name: string, nodes: any[], line?: number): DTypes.Type {
    const base = this.generics.get(name);
    if (!base) throw new DSError(`Generic '${name}' must be declared before it is used`, line);
    const args = this.typeList(nodes);
    if (args.some(a => a.wrapType === "shared")) throw new DSError(`Shared types cannot be used as type arguments of '${name}'`, line);
    return DTypes.instantiate(base, args, line);
  }

  private getType(children: any, allowPack = false, allowUnsafe = false): DTypes.Type {
    if (children.type) {
      const inner = this.getType(children.type[0].children, allowPack, allowUnsafe);
      return children.Const ? { ...inner, const: true } : inner;
    }
    const [first, ...others] = children.singleType;
    if (!others.length) return this.getSingleType(first.children, allowPack, allowUnsafe);
    // `const A | B` makes the whole union const, no other mark goes on a union
    const line = this.lineOf(first.children);
    if (others.some((n: any) => n.children.Const) || children.singleType.some((n: any) => n.children.Shared || n.children.Unsafe || n.children.Ellipsis)) {
      throw new DSError(`Only 'const' goes on a union, written in front of it`, line);
    }
    const union = DTypes.union(children.singleType.map((n: any) => this.getSingleType(n.children)), line);
    return first.children.Const ? { ...union, const: true } : union;
  }

  private getSingleType(children: any, allowPack = false, allowUnsafe = false): DTypes.Type {
    if (children.LParen) {
      const name = children.StringLiteral[0].image.slice(1, -1);
      return { kind: "struct", type: { name, properties: {} }, pureCppClass: true };
    }

    let typeName = 'None';
    if (children.Identifier)                   typeName = this.nameOf(children);
    else if (children.String)                  typeName = 'String';
    else if (children.Integer || children.Int) typeName = 'Integer';
    else if (children.Boolean)                 typeName = 'Bool';
    else if (children.Float)                   typeName = 'Float';

    const param = this.typeParams.get(typeName);
    if (children.Ellipsis || param?.typeParam?.pack) {
      if (!children.Ellipsis || !param?.typeParam?.pack || !allowPack || children.type) {
        throw new DSError(`'...' is only for a variadic type parameter, as in Function<R, ...Args>`, this.lineOf(children));
      }
      return param;
    }

    let resolved: DTypes.Type;
    if (children.type && this.generics.has(typeName)) {
      resolved = this.instance(typeName, children.type, this.lineOf(children));
    } else if (children.type) {
      const [first, ...rest] = this.typeList(children.type);
      if (first.typeParam?.pack) throw new DSError(`A variadic type parameter cannot be used here`, this.lineOf(children));
      if (typeName === 'Function') {
        resolved = {
          kind: 'function',
          type: { name: 'Function', params: rest.map((t, i) => ({ name: `arg${i}`, type: t })), returnType: first }
        };
      } else {
        if (first.wrapType === "shared") {
          throw new DSError(`Shared type cannot be used as a sub-type, use shared ${typeName}<...> instead of ${typeName}<shared ...>`, this.lineOf(children));
        }
        if (rest.length) {
          throw new DSError(`Type '${typeName}' takes one type argument, got ${rest.length + 1}`, this.lineOf(children));
        }
        resolved = DTypes.resolveGeneric(typeName, first, this.lineOf(children));
      }
    } else {
      if (this.generics.has(typeName) && !this.classes.has(typeName)) throw new DSError(`Generic '${typeName}' needs type arguments`, this.lineOf(children));
      const name = param || this.classes.has(typeName) ? typeName : this.qualify(typeName, this.lineOf(children));
      if (!param && !this.classes.has(typeName) && !this.localTypes.has(typeName) && !DTypes.isBuiltinName(typeName)) {
        throw new DSError(`Unknown type '${typeName}' (built-in types are capitalized, as in 'Int')`, this.lineOf(children));
      }
      try {
        resolved = param ?? this.classes.get(typeName) ?? DTypes.resolve(name);
      } catch (e) {
        // resolve does not know the line, and while parsing the line stack still says 1
        if (e instanceof DSError && e.line === undefined) throw new DSError(e.raw, this.lineOf(children));
        throw e;
      }
    }

    if (children.Question) resolved = DTypes.resolveGeneric('Optional', resolved, this.lineOf(children));
    // a shared class object is still a reference: the mark says its method calls lock it
    if (children.Shared && DTypes.isUserClass(resolved)) return { ...resolved, sharedObject: true };
    // `shared T?` of a class is the shared object or None, not a shared variable
    if (children.Shared && DTypes.isOptional(resolved) && DTypes.isUserClass(resolved.typeArgs![0])) {
      return DTypes.resolveGeneric('Optional', { ...resolved.typeArgs![0], sharedObject: true }, this.lineOf(children));
    }

    // a channel is already made for several threads: `shared` adds nothing
    if (children.Shared && DTypes.isChannel(resolved)) return resolved;
    if (children.Shared) return { ...resolved, wrapType: "shared" };
    if (children.Const) return { ...resolved, const: true };
    if (children.Unsafe) {
      if (!allowUnsafe) throw new DSError(`'unsafe' is only for variables, fields and function parameters`, this.lineOf(children));
      if (!(DTypes.isList(resolved) || DTypes.isStruct(resolved)) || resolved.pureCppClass) throw new DSError(`'unsafe' is only for lists and structs`, this.lineOf(children));
      return { ...resolved, unsafe: true };
    }
    return resolved;
  }
}

// Index of the `}` closing a `${`, skipping nested braces and strings. -1 if there is none
function closingBrace(text: string, from: number): number {
  const token = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[{}]/g;
  token.lastIndex = from;
  let depth = 0;
  for (let m; (m = token.exec(text));) {
    if (m[0] === '{') depth++;
    else if (m[0] === '}' && depth-- === 0) return m.index;
  }
  return -1;
}
