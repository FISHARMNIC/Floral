// Forward references: a top level function, type or class is compiled before the first statement that names it.
// Works on the CST, as the parser already needs a type's declaration to read the types written with it
import { cppName } from './cppNames';
import { BUILTIN_FUNCTIONS } from '../compiler/builtins';

export type Declared = { kind: 'type' | 'class' | 'function'; name: string; cst: any };
// statements that use each other (usually just one), in the order to compile them
export type Group = { cst: any; declared?: Declared }[];

export function inOrder(statements: any[] = []): Group[] {
    const items = statements.map(cst => ({ cst, declared: declaredBy(cst.children) }));
    const uses = items.map(item => names(item.cst));
    const byName = new Map<string, number[]>();
    const globals = new Map<string, number>();
    // imports, `declare` and C++: nothing moves above one of these
    const barriers: number[] = [];
    items.forEach(({ cst, declared }, i) => {
        const inner = cst.children.exportDeclaration?.[0].children ?? cst.children;
        if (declared) byName.set(declared.name, [...(byName.get(declared.name) ?? []), i]);
        else if (inner.declaration) globals.set(inner.declaration[0].children.Identifier[0].image, i);
        if (inner.importStatement || inner.declareStatement || (!declared && [...uses[i]].some(n => n.startsWith('cpp')))) barriers.push(i);
    });

    // the last statement that must have run before `j` can be compiled
    const needed = (j: number, seen = new Set<number>()): number => {
        seen.add(j);
        let last = Math.max(-1, ...barriers.filter(b => b < j));
        for (const name of uses[j]) {
            const global = globals.get(name);
            if (global !== undefined && global < j) last = Math.max(last, global);
            for (const k of byName.get(name) ?? []) if (!seen.has(k)) last = Math.max(last, needed(k, seen));
        }
        return last;
    };

    // Tarjan: groups of statements that use each other come out after everything they use
    const groups: Group[] = [];
    const index = new Map<number, number>(), low = new Map<number, number>();
    const open: number[] = [];
    const visit = (u: number) => {
        index.set(u, index.size);
        low.set(u, index.get(u)!);
        open.push(u);
        for (const name of uses[u]) {
            const targets = byName.get(name) ?? [];
            // a later overload of an earlier function stays where it is, so calls between them mean what they did
            const forward = targets.length && targets[0] > u && !Object.hasOwn(BUILTIN_FUNCTIONS, name) && targets.every(j => needed(j) < u);
            for (const v of targets) {
                if (v === u || (v > u && !forward)) continue;
                if (!index.has(v)) visit(v);
                if (open.includes(v)) low.set(u, Math.min(low.get(u)!, low.get(v)!));
            }
        }
        if (low.get(u) !== index.get(u)) return;
        const group = open.splice(open.indexOf(u)).sort((a, b) => rank(items[a].declared) - rank(items[b].declared) || a - b);
        groups.push(group.map(i => items[i]));
    };
    items.forEach((_, i) => { if (!index.has(i)) visit(i); });
    return groups;
}

const rank = (d?: Declared) => d?.kind === 'type' ? 0 : d?.kind === 'class' ? 1 : 2;

function declaredBy(statement: any): Declared | undefined {
    const inner = statement.exportDeclaration?.[0].children ?? statement;
    for (const [rule, kind] of [['typeDef', 'type'], ['classDef', 'class'], ['functionDef', 'function']] as const) {
        const cst = inner[rule]?.[0].children;
        if (cst) return { kind, name: cst.Identifier[0].image, cst };
    }
}

// every name a statement writes, without the members after a `.`
function names(node: any): Set<string> {
    const tokens: any[] = [];
    const collect = (n: any) => {
        if (n.children) for (const list of Object.values(n.children)) (list as any[]).forEach(collect);
        else tokens.push(n);
    };
    collect(node);
    tokens.sort((a, b) => a.startOffset - b.startOffset);
    const found = new Set<string>();
    tokens.forEach((t, i) => {
        if (t.tokenType.name === 'Identifier') {
            if (tokens[i - 1]?.tokenType.name !== 'Dot') found.add(t.image);
        }
        else if (t.tokenType.name === 'StringLiteral') {
            // `"${name()}"`
            for (const [, code] of t.image.matchAll(/\$\{([^}]*)\}/g)) for (const [word] of code.matchAll(/(?<![.\w])[a-zA-Z_]\w*/g)) found.add(cppName(word));
        }
    });
    return found;
}
