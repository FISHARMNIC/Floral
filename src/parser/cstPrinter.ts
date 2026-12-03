import * as ast from './ast';
import { DTypes } from '../compiler/DTypes';
import { DSError } from '../compiler/DSError';
import { DaisyParser } from './index';

export class CSTPrinter {
  // classes seen so far, so type names resolve to them
  private classes = new Map<string, DTypes.Type>();
  private generics = new Map<string, DTypes.Type>();
  // type parameters of the generic class being visited
  private typeParams = new Map<string, DTypes.Type>();

  constructor(private lineMap: number[] = [], private parser?: DaisyParser) {}

  visit(cst: any): ast.Program {
    return { type: 'Program', statements: this.visitStatements(cst.children.statement) };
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
    if (children.typeDef)           return [this.visitTypeDef(only('typeDef'))];
    if (children.classDef)          return [this.visitClassDef(only('classDef'))];
    if (children.declaration)       return [this.visitDeclaration(only('declaration'))];
    if (children.functionDef)       return [this.visitFunctionDef(only('functionDef'))];
    if (children.whileStatement)    return [this.visitWhileStatement(only('whileStatement'))];
    if (children.repeatStatement)   return [this.visitRepeatStatement(only('repeatStatement'))];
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
    const path = children.StringLiteral[0].image.slice(1, -1);
    const namespace = children.Identifier[0].image;
    return { type: 'ImportStatement', path, namespace, line: this.lineOf(children) };
  }

  private visitExportDeclaration(children: any): ast.ExportDeclaration {
    const line = this.lineOf(children);
    let declaration: ast.ExportDeclaration['declaration'];
    if (children.functionDef)      declaration = this.visitFunctionDef(children.functionDef[0].children);
    else if (children.declaration) declaration = this.visitDeclaration(children.declaration[0].children);
    else if (children.typeDef)     declaration = this.visitTypeDef(children.typeDef[0].children);
    else                           declaration = { type: 'Identifier', name: children.Identifier[0].image, line };
    return { type: 'ExportDeclaration', declaration, line };
  }

  private visitParamList(children: any): ast.Param[] {
    return (children.paramList?.[0].children.param ?? []).map((p: any) => ({
      name: p.children.Identifier[0].image,
      type: p.children.type ? this.getType(p.children.type[0].children) : undefined,
    }));
  }

  private visitFunctionDef(children: any): ast.FunctionDef {
    const name = children.Identifier[0].image;
    const params = this.visitParamList(children);
    const returnType = children.type ? this.getType(children.type[0].children) : DTypes.resolve('None');
    const body = this.visitBlock(children.block?.[0]);
    return { type: 'FunctionDef', name, params, returnType, body, line: this.lineOf(children) };
  }

  private visitDeclaration(children: any): ast.Declaration {
    const kind = children.Let ? 'let' : children.Restricted ? 'restricted' : children.Shared ? 'shared' : 'const';
    const name = children.Identifier[0].image;
    const value = children.expression ? this.visitExpression(children.expression[0].children) : undefined;
    const varType = children.type ? this.getType(children.type[0].children) : undefined;
    return { type: 'Declaration', kind, name, value, varType, line: this.lineOf(children) };
  }

  private visitReturnStatement(children: any): ast.ReturnStatement {
    const expression = children.expression ? this.visitExpression(children.expression[0].children) : undefined;
    return { type: 'ReturnStatement', expression, line: this.lineOf(children) };
  }

  private visitTypeDef(children: any): ast.TypeDef {
    const name = children.Identifier[0].image;
    const fields: ast.TypeField[] = children.typeField.map((field: any) => ({
      name: field.children.Identifier[0].image,
      fieldType: this.getType(field.children.type[0].children),
    }));
    return { type: 'TypeDef', name, fields, line: this.lineOf(children) };
  }

  private visitClassDef(children: any): ast.ClassDef {
    const name = children.Identifier[0].image;
    const typeParams: DTypes.TypeParam[] | undefined = children.typeParam?.map((p: any) => ({
      name: p.children.Identifier[0].image,
      pack: !!p.children.Ellipsis,
    }));
    const classType: DTypes.Type = { kind: 'class', type: { name, properties: {}, methods: {}, isUserClass: true, typeParams } };
    if (typeParams) {
      if (typeParams.slice(0, -1).some(p => p.pack)) throw new DSError(`Only the last type parameter of '${name}' can be variadic`, this.lineOf(children));
      if (new Set(typeParams.map(p => p.name)).size !== typeParams.length) throw new DSError(`Duplicate type parameter in class '${name}'`, this.lineOf(children));
      for (const p of typeParams) this.typeParams.set(p.name, DTypes.typeParamRef(p));
      this.generics.set(name, classType);
      // inside its own body the bare name means this instantiation
      this.classes.set(name, DTypes.instantiate(classType, [...this.typeParams.values()]));
    } else {
      this.classes.set(name, classType);
    }
    const fields = (children.declaration ?? []).map((d: any) => this.visitDeclaration(d.children));
    const methods = (children.functionDef ?? []).map((f: any) => this.visitFunctionDef(f.children));
    if (typeParams) this.classes.delete(name);
    this.typeParams.clear();
    return { type: 'ClassDef', name, classType, fields, methods, line: this.lineOf(children) };
  }

  private visitWhileStatement(children: any): ast.WhileStatement {
    const condition = this.visitExpression(children.expression[0].children);
    const body = this.visitBlock(children.block?.[0]);
    return { type: 'WhileStatement', condition, body, line: this.lineOf(children) };
  }

  private visitRepeatStatement(children: any): ast.RepeatStatement {
    const counter = children.Identifier[0].image;
    const expressions = children.expression.map((e: any) => this.visitExpression(e.children));
    const start = expressions.shift();
    const body = this.visitBlock(children.block?.[0]);
    return { type: 'RepeatStatement', counter, start, times: expressions[0], body, line: this.lineOf(children) };
  }

  private visitIfStatement(children: any): ast.IfStatement {
    const condition = this.visitExpression(children.expression[0].children);
    const thenBranch = this.visitBlock(children.block?.[0]);
    const elifBranches: ast.ElifBranch[] = (children.Elif ?? []).map((_: any, i: number) => ({
      condition: this.visitExpression(children.expression[i + 1].children),
      body: this.visitBlock(children.block?.[i + 1]),
    }));
    const elseBranch = children.Else ? this.visitBlock(children.block?.[elifBranches.length + 1]) : undefined;
    return { type: 'IfStatement', condition, thenBranch, elifBranches, elseBranch, line: this.lineOf(children) };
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

  private visitAssignmentExpr(children: any): ast.Expression {
    const expr = this.visitLogicalOrExpr(children.logicalOrExpr[0].children);
    if (!children.Equals) return expr;

    const line = this.lineOf(children);
    if (expr.type !== 'Identifier' && expr.type !== 'IndexAccess' && expr.type !== 'FieldAccess') {
      throw new DSError("Assignment target must be an identifier, index, or field access", line);
    }
    const value = this.visitLogicalOrExpr(children.logicalOrExpr[1].children);
    return { type: 'AssignmentExpr', target: expr, value, line };
  }

  private visitLogicalOrExpr(children: any): ast.Expression {
    return this.foldBinaryExpr(children, 'logicalAndExpr', c => this.visitLogicalAndExpr(c), ['OrOr']);
  }

  private visitLogicalAndExpr(children: any): ast.Expression {
    return this.foldBinaryExpr(children, 'comparisonExpr', c => this.visitComparisonExpr(c), ['AndAnd']);
  }

  private visitComparisonExpr(children: any): ast.Expression {
    return this.foldBinaryExpr(children, 'addExpr', c => this.visitAddExpr(c),
      ['EqualEqual', 'NotEqual', 'LessEqual', 'GreaterEqual', 'Less', 'Greater']);
  }

  private visitAddExpr(children: any): ast.Expression {
    return this.foldBinaryExpr(children, 'mulExpr', c => this.visitMulExpr(c), ['Plus', 'Minus']);
  }

  private visitMulExpr(children: any): ast.Expression {
    return this.foldBinaryExpr(children, 'unaryExpr', c => this.visitUnaryExpr(c), ['Star', 'Slash', 'Percent']);
  }

  private visitUnaryExpr(children: any): ast.Expression {
    const line = this.lineOf(children);
    if (children.powerExpr) return this.visitPowerExpr(children.powerExpr[0].children);
    const expression = this.visitUnaryExpr(children.unaryExpr[0].children);
    const type = children.Spawn ? 'SpawnExpr' : children.Await ? 'AwaitExpr' : children.Bang ? 'NotExpr' : 'NegExpr';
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
        expr = { type: 'FieldAccess', object: expr, field: name, line };
      } else {
        const args = (suffix.argList?.[0].children.expression ?? []).map((e: any) => this.visitExpression(e.children));
        if (expr.type === 'Identifier' && this.generics.has(expr.name)) throw new DSError(`Generic class '${expr.name}' needs type arguments: ${expr.name}<...>(...)`, line);
        if (expr.type === 'Identifier')       expr = { type: 'FunctionCall', name: expr.name, args, line };
        else if (expr.type === 'FieldAccess') expr = { type: 'MethodCall', object: expr.object, method: expr.field, args, line };
        else                                  expr = { type: 'ExprCall', callee: expr, args, line };
      }
    }

    return expr;
  }

  private visitPrimary(children: any): ast.Expression {
    const line = this.lineOf(children);
    if (children.Identifier)     return { type: 'Identifier', name: children.Identifier[0].image, line };
    if (children.IntegerLiteral) return { type: 'IntegerLiteral', value: children.IntegerLiteral[0].image, line };
    if (children.FloatLiteral)   return { type: 'FloatLiteral', value: children.FloatLiteral[0].image.replace(/f$/, ''), line };
    if (children.StringLiteral) {
      const content = children.StringLiteral[0].image.slice(1, -1);
      if (content.includes('${')) return this.visitInterpolatedString(content, line);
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
      const name = gen.Identifier[0].image;
      const args = (gen.argList?.[0].children.expression ?? []).map((e: any) => this.visitExpression(e.children));
      return { type: 'FunctionCall', name, args, instance: this.instance(name, gen.type, line), line };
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
    const structName = children.Identifier[0].image;
    const fields = (children.structField || []).map((f: any) => ({
      name: f.children.Identifier[0].image,
      value: this.visitExpression(f.children.expression[0].children),
    }));
    return { type: 'StructLiteral', structName, fields, line: this.lineOf(children) };
  }

  // Splits "hello ${name} world ${x + 1}" into alternating strings and parsed expressions.
  private visitInterpolatedString(content: string, line?: number): ast.InterpolatedString {
    const parts: Array<string | ast.Expression> = [];
    const re = /\$\{([^}]*)\}/g;
    let last = 0, match: RegExpExecArray | null;
    while ((match = re.exec(content)) !== null) {
      if (match.index > last) parts.push(content.slice(last, match.index));
      parts.push(this.parser!.parseExpression(match[1], line));
      last = match.index + match[0].length;
    }
    if (last < content.length) parts.push(content.slice(last));
    return { type: 'InterpolatedString', parts, line };
  }

  private visitLambda(children: any): ast.LambdaExpr {
    const params = this.visitParamList(children);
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
    if (!base) throw new DSError(`Generic class '${name}' must be declared before it is used`, line);
    const args = this.typeList(nodes);
    if (args.some(a => a.wrapType === "shared")) throw new DSError(`Shared types cannot be used as type arguments of '${name}'`, line);
    return DTypes.instantiate(base, args);
  }

  private getType(children: any, allowPack = false): DTypes.Type {
    if (children.LParen) {
      const name = children.StringLiteral[0].image.slice(1, -1);
      return { kind: "struct", type: { name, properties: {} }, pureCppClass: true };
    }

    let typeName = 'None';
    if (children.Identifier)                   typeName = children.Identifier[0].image;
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
      if (this.generics.has(typeName) && !this.classes.has(typeName)) throw new DSError(`Generic class '${typeName}' needs type arguments`, this.lineOf(children));
      resolved = param ?? this.classes.get(typeName) ?? DTypes.resolve(typeName);
    }

    if (children.Shared && DTypes.isUserClass(resolved)) {
      throw new DSError(`Class objects cannot be shared, make the fields of '${typeName}' shared instead`, this.lineOf(children));
    }

    if (children.Shared) return { ...resolved, wrapType: "shared" };
    if (children.Const) return { ...resolved, const: true };
    return resolved;
  }
}
