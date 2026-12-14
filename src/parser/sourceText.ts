import * as ast from "./ast";

// an expression as it was written, near enough, for error messages
export function sourceText(node: ast.Expression): string {
    const list = (nodes: ast.Expression[]) => nodes.map(sourceText).join(", ");
    switch (node.type) {
        case 'Identifier': return node.self ? `this.${node.name}` : node.name;
        case 'IntegerLiteral': case 'FloatLiteral': case 'BooleanLiteral': return String(node.value);
        case 'StringLiteral': return `"${node.value}"`;
        case 'NoneExpr': return 'None';
        case 'FieldAccess': return `${sourceText(node.object)}.${node.field}`;
        case 'IndexAccess': return `${sourceText(node.object)}[${sourceText(node.index)}]`;
        case 'GroupExpr': return `(${sourceText(node.expression)})`;
        case 'NamedArg': return `${node.name}: ${sourceText(node.value)}`;
        case 'FunctionCall': return `${node.name}(${list(node.args)})`;
        case 'ExprCall': return `${sourceText(node.callee)}(${list(node.args)})`;
        case 'MethodCall':
            // `x?` and `x!`, see CSTPrinter.visitPostfixExpr
            if (node.method === 'hasValue' && !node.args.length) return `${sourceText(node.object)}?`;
            if (node.method === 'get' && node.args[0]?.type === 'StringLiteral') return `${sourceText(node.object)}!`;
            return `${sourceText(node.object)}.${node.method}(${list(node.args)})`;
        case 'LambdaExpr': return "lam(...)";
        case 'ListLiteral': return `[${list(node.elements)}]`;
        default: return "this value";
    }
}
