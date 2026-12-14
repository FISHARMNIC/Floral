// @todo clean up each primitive is defined like 1000 times throughout this file

import { cppName } from "../parser/cppNames";
import type * as ast from "../parser/ast";
import { DSError } from "./DSError";


export namespace DTypes {

    export enum Primitive {
        // Raw (unwrapped) types
        Integer = `Daisy::Integer`,
        Byte    =  `Daisy::Byte`,
        String = `Daisy::String`,
        Float = `Daisy::Float`,
        Bool = `Daisy::Bool`,
        None = `void`
    };

    export enum SharedPrimitive {
        Integer = `Daisy::SharedInteger`,
        Byte    =  `Daisy::SharedByte`,
        String = `Daisy::SharedString`,
        Float = `Daisy::SharedFloat`,
        Bool = `Daisy::SharedBool`
    };

    type TypeBase =
        | { kind: "function", type: Function }
        | { kind: "struct", type: Struct }
        | { kind: "primitive", type: Primitive }
        | { kind: "class", type: Class }
        // text: the value is formatted into a string, see rejectFuture
        | { kind: "any", text?: boolean }
        | { kind: "list", type: List }

    // wrapped: true means this value requires ->get() to read
    // typeParam: a generic class's type parameter. typeArgs/retype: how to rebuild a generic type with other arguments
    export type Type = TypeBase & { wrapType?: undefined | "shared" | "local", pureCppClass?: boolean, const?: boolean, unsafe?: boolean, sharedObject?: boolean,
        rebindable?: boolean, // a `let` holding a const object, which may be given another one
        // an unshared global seen from inside a function: reads as const
        globalView?: boolean,
        // on a variable: the object in it is reached through a field, or through this parameter of its function
        root?: "field" | number, autoCasts?: Type[], typeParam?: TypeParam, typeArgs?: Type[], retype?: (args: Type[]) => Type };

    // sharedSlot: a `shared T x` field is filled by the constructor, so a class T means shared objects.
    // unsetSlot: such a field the constructor may leave empty, which keeps class objects out of T
    export type TypeParam = { name: string, pack: boolean, sharedSlot?: boolean, unsetSlot?: string };

    // locked: set on fields reached through a shared struct. `expr` reads the field from `__s` inside root's lock
    export type TypedValue = { name: string, type: Type, isGlobal?: boolean, elements?: TypedValue[], locked?: { root: string, expr: string }, label?: string,
        // the expression an argument was written as, for messages and escape checks
        source?: ast.Expression,
        // a deep copy made just here
        copied?: boolean,
        // on a parameter: C++ that makes its default value
        defaultValue?: string, fresh?: boolean,
        // the operands of a String `a + b + c`
        concat?: string[],
        // the parts of a list join `a + b + c`, and what `s = s + ...` must start with to append to s
        join?: { head: string, parts: string[] },
        // the code when the value of an assignment is not used
        unused?: string,
        // a shared Int plus or minus a constant or local
        step?: { head: string, by: string },
        // on `this`: call when the object is marked shared
        share?: () => void };
    export type MarkedFunctions = Record<string, Function>;
    export type MarkedTypes = Record<string, Type>;

    export type Function<T extends Type = Type> = {
        returnType: T,
        params: TypedValue[],
        name: string,
        cname?: string,
        isPseudomethod?: boolean,
        // modifies its receiver, so it cannot be called on a const value
        mutates?: boolean,
        minParams?: number,
        variadic?: boolean,
        // its parameters have no names to pass arguments by
        positional?: boolean,
        // a function held by a variable, field or expression, `cname` reads it
        isValue?: boolean,
        // a lambda that captures an object of a local class
        local?: boolean,
        // a lambda that captured an object that is neither const nor shared: it cannot reach another thread
        holds?: string,
        // indexes of the parameters whose function reaches another thread, checked at each call
        escaping?: Set<number>,
        // by parameter index: the object given there leaves the call's reach, or is stored in the method's object
        leaks?: Set<number>,
        stores?: Set<number>,
        // a method that returns `this`
        givesSelf?: boolean,
        // by parameter index: whether the object given there gets changed, asked once everything is walked
        changed?: Map<number, ((seen: Set<unknown>) => boolean)[]>,
        // a list method that runs its function before it returns. "indexed" may also hand it the item's index, a "predicate" is that and returns a Bool
        callback?: "immediate" | "indexed" | "predicate",
        // a list method given an item: it keeps it, or compares it
        takesItem?: "stores" | "searches",
        // a list method whose result is an item or items of the list
        handsOut?: boolean,
        // cannot be the target of `spawn`
        noSpawn?: boolean,
        // the argument is wrapped in a lambda so the builtin can re-evaluate it
        lazy?: boolean,
        // every `def` of this name (or constructor), when there are several: see pickOverload
        overloads?: Function[],
        // the C++ name of a second or later overload
        cpp?: string,
        // set on a function with untyped parameters: the instance for these arguments
        instantiate?: (args: TypedValue[]) => Function,
        // set on such an instance: its name in errors, and whether its return type comes from its returns
        displayName?: string,
        def?: string, // `file:line` of the `def`, for `bud --graph`
        inferReturn?: "pending" | "done",
        // set on class methods: C++ expression for the object the method runs on
        receiver?: string,
        inferReturnType?: (objectType: Type, lambdaReturnType: Type) => Type,
        inferReturnTypeFromSelf?: (objectType: Type) => Type,
        inferReturnTypeFromArgs?: (args: TypedValue[]) => Type,
    };

    export type Struct = {
        properties: MarkedTypes,
        name: string,
        // set on a generic type
        typeParams?: TypeParam[]
    };

    export type Class = {
        properties: MarkedTypes,
        name: string,
        methods: MarkedFunctions,
        // set on an imported module: the C++ name of each of its variables
        globals?: Record<string, string>,
        // declared with `class`: values are references (std::shared_ptr) to one object
        isUserClass?: boolean,
        // which built-in type this is
        builtin?: "Handler" | "Future" | "TimeoutResponse" | "Optional" | "Channel" | "ChannelFuture" | "Signal" | "Union",
        // on a Handler: the `def` of the function it was spawned from, for `bud --graph`
        spawned?: string,
        // `local class`: its objects never reach another thread (see Walker.checkNotLocal)
        local?: boolean,
        // set on a generic class
        typeParams?: TypeParam[],
        // set on an instantiation of one
        generic?: Class,
        // how many types the variadic parameter must have, fixed by calls inside the class
        packArity?: number,
        // `class Dog extends Animal`: Animal. hasChildren makes its methods virtual
        parent?: Class,
        hasChildren?: boolean,
        // its fields as the walker declared them, so a child class sees them too
        fieldScope?: { variables: Record<string, Type>, cnames?: Map<string, string> },
        // to tell which methods change the object (walker: changesObject): the methods declared here,
        // those writing a field themselves, the methods each calls on this object or a field, and subclasses
        fields?: string[],
        own?: Set<string>,
        plain?: Set<string>,
        direct?: Set<string>,
        calls?: Map<string, [Class, string, boolean][]>,
        // by method: whether what it passes on to functions gets changed there
        passes?: Map<string, ((seen: Set<unknown>) => boolean)[]>,
        children?: Class[]
    };

    export type List = {
        itemType: Type
    };

    export type GenericFactory = (t: Type) => Type;

    const RECEIVE_FUTURE = "Daisy::Threads::ReceiveFuture";

    export function builtin(type: Type): Class["builtin"] {
        return isClass(type) ? type.type.builtin : undefined;
    }

    export function isChannel(type: Type): boolean {
        return builtin(type) === "Channel";
    }

    export function isFuture(type: Type): boolean {
        return builtin(type) === "Future";
    }

    // internal registries
    const _declared: MarkedTypes = {
        "Integer": { kind: "primitive", type: Primitive.Integer },
        "Int": { kind: "primitive", type: Primitive.Integer },
        "Byte": {kind: "primitive", type: Primitive.Byte},
        "String": { kind: "primitive", type: Primitive.String },
        "Float": { kind: "primitive", type: Primitive.Float },
        "Bool": { kind: "primitive", type: Primitive.Bool },
        "None": { kind: "primitive", type: Primitive.None },
        "Complex": {
            kind: "class",
            type: {
                name: "Daisy::Complex",
                properties: {},
                methods: {
                    "real": { name: "real", cname: "Daisy::util::complex_real", params: [{ name: "self", type: { kind: "any" } as Type }], returnType: { kind: "primitive", type: Primitive.Float }, isPseudomethod: true },
                    "imag": { name: "imag", cname: "Daisy::util::complex_imag", params: [{ name: "self", type: { kind: "any" } as Type }], returnType: { kind: "primitive", type: Primitive.Float }, isPseudomethod: true },
                    "abs":  { name: "abs",  cname: "Daisy::util::complex_abs",  params: [{ name: "self", type: { kind: "any" } as Type }], returnType: { kind: "primitive", type: Primitive.Float }, isPseudomethod: true },
                    "arg":  { name: "arg",  cname: "Daisy::util::complex_arg",  params: [{ name: "self", type: { kind: "any" } as Type }], returnType: { kind: "primitive", type: Primitive.Float }, isPseudomethod: true },
                    "norm": { name: "norm", cname: "Daisy::util::complex_norm", params: [{ name: "self", type: { kind: "any" } as Type }], returnType: { kind: "primitive", type: Primitive.Float }, isPseudomethod: true },
                    "conj": { name: "conj", cname: "Daisy::util::complex_conj", params: [{ name: "self", type: { kind: "any" } as Type }], returnType: { kind: "class", type: { name: "Daisy::Complex", properties: {}, methods: {} } } as Type, isPseudomethod: true },
                }
            }
        } as Type,
    };

    const _autoCasts: Record<string, Type[]> = {
        "Integer": [resolve("Byte"), resolve("Float")],
        "Int": [resolve("Byte"), resolve("Float")],
        "Byte" : [resolve("Integer")]
    }

    const _generics: Record<string, GenericFactory> = {
        // Handler is always wrapped. owns a future+channel
        "Handler": (t: Type) => ({
            kind: "class",
            wrapped: true,
            type: {
                builtin: "Handler",
                name: `Daisy::Threads::Handler<${toCpp(t)}>`,
                properties: {},
                methods: {
                    "await": {
                        name: "await",
                        noSpawn: true,
                        params: [],
                        returnType: t
                    },
                    "send": {
                        name: "send",
                        noSpawn: true,
                        params: [{ name: "msg", type: resolve("String") }],
                        returnType: resolve("None"),
                        minParams: 0
                    },
                    "receive": {
                        name: "receive",
                        noSpawn: true,
                        params: [],
                        returnType: resolveGeneric("Future", resolve("String"))
                    },
                    "onFinish": {
                        name: "onFinish",
                        noSpawn: true,
                        // (status, result, error), a thread without a result passes (status, error)
                        params: [{ name: "fn", type: { kind: "function", type: { name: "Function", params: [
                            { name: "status", type: resolve("Int") },
                            ...(StringifyType(t) === "None" ? [] : [{ name: "result", type: isOptional(t) ? t : resolveGeneric("Optional", t) }]),
                            { name: "error", type: resolveGeneric("Optional", resolve("String")) },
                        ], returnType: resolve("None") } } }],
                        returnType: resolve("None")
                    },
                    "done": {
                        name: "done",
                        noSpawn: true,
                        params: [],
                        returnType: resolve("Bool")
                    },
                    "canReceive": {
                        name: "canReceive",
                        noSpawn: true,
                        params: [],
                        returnType: resolve("Bool")
                    },
                    "pending": {
                        name: "pending",
                        noSpawn: true,
                        params: [],
                        returnType: resolve("Integer")
                    }
                }
            }
        }),
        // what receive() gives. Messages are strings, so it is the only future there is
        "Future": (t: Type) => {
            if (!isPrimitive(t) || t.type !== Primitive.String) throw new DSError(`The only future is Future<String>, what receive() gives`);
            return {
                kind: "class",
                type: {
                    builtin: "Future",
                    name: RECEIVE_FUTURE,
                    properties: {},
                    methods: {
                        "await": { name: "await", noSpawn: true, params: [], returnType: resolveGeneric("Optional", t) }
                    }
                }
            };
        },
        // List is not inherently shared
        "List": (t: Type) => {
            if (isPrimitive(t) && t.type === Primitive.None) throw new DSError(`A list cannot hold None`);
            return { kind: "list", type: { itemType: t } };
        },
        "TimeoutResponse": (t: Type) => ({
            kind: "class" as const,
            type: {
                builtin: "TimeoutResponse",
                name: `Daisy::Timing::TimeoutResponse<${toCpp(t)}>`,
                properties: {
                    "fail": resolve("Bool"),
                    ...(toCpp(t) !== Primitive.None && { "res": t })
                },
                methods: {}
            }
        }),
        // T?, a value or nothing. x? and x! are hasValue() and get(), see CSTPrinter.visitPostfixExpr
        "Optional": (t: Type) => ({
            kind: "class" as const,
            type: {
                builtin: "Optional",
                name: `Daisy::Optional<${toCpp(t)}>`,
                properties: {},
                methods: {
                    "hasValue": { name: "hasValue", noSpawn: true, params: [], returnType: resolve("Bool") },
                    "get": { name: "get", noSpawn: true, params: [{ name: "name", type: resolve("String") }], minParams: 0, returnType: t },
                    "valueOr": { name: "valueOr", noSpawn: true, params: [{ name: "fallback", type: t }], returnType: t },
                }
            }
        }),
        // Channel<T>: a queue between threads, each message goes to one receiver
        "Channel": (t: Type) => ({
            kind: "class" as const,
            type: {
                builtin: "Channel",
                name: `Daisy::Channel<${toCpp(t)}>`,
                properties: {},
                methods: {
                    "send": { name: "send", noSpawn: true, params: [{ name: "msg", type: t }], returnType: resolve("None") },
                    "receive": {
                        name: "receive",
                        noSpawn: true,
                        params: [],
                        returnType: { kind: "class" as const, type: {
                            builtin: "ChannelFuture",
                name: `Daisy::ChannelFuture<${toCpp(t)}>`,
                            properties: {},
                            methods: { "await": { name: "await", noSpawn: true, params: [], returnType: resolveGeneric("Optional", t) } }
                        } }
                    },
                    "close": { name: "close", noSpawn: true, params: [], returnType: resolve("None") },
                }
            }
        }),
        "Signal": (t: Type) => ({
            kind: "class" as const,
            type: {
                builtin: "Signal",
                name: `Daisy::Signal<${toCpp(t)}>`,
                properties: {},
                methods: {
                    "wait": {
                        name: "wait",
                        noSpawn: true,
                        params: [],
                        returnType: t,
                        minParams: 0
                    },
                    "notify": {
                        name: "notify",
                        noSpawn: true,
                        params: [{name: "nv", type: t}],
                        returnType: resolve("None"),
                        minParams: 0
                    },
                }
            }
        })
    };

    // a method of a String beyond the first ones: `params` come after the string itself
    function stringMethod(name: string, returns: string, params: [string, string][] = []): DTypes.Function {
        return {
            name, cname: `Daisy::util::str${name.toLowerCase()}`, isPseudomethod: true, returnType: resolve(returns),
            params: [["self", "String"], ...params].map(([param, type]) => ({ name: param, type: resolve(type) }))
        };
    }

    // a list method that looks for an item or calls `fn(item)`
    function listMethod(name: string, returnType: Type, param?: "item" | "fn"): DTypes.Function {
        const any: Type = { kind: "any" };
        const fn: Type = { kind: "function", type: { name: "callback", params: [{ name: "item", type: any }], returnType: any } };
        return {
            name, cname: `Daisy::util::list${name.toLowerCase()}`, isPseudomethod: true, returnType,
            params: [{ name: "self", type: any }, ...(param ? [{ name: param, type: param === "fn" ? fn : any }] : [])]
        };
    }

    const _pseudoMethods: Record<string, MarkedFunctions | Record<string, MarkedFunctions>> = {
        "primitive": {
            [Primitive.Integer]: {
                "toString": {
                    name: "toString",
                    cname: "Daisy::util::toString",
                    params: [{ name: "self", type: resolve("Integer") }],
                    returnType: resolve("String"),
                    isPseudomethod: true
                },
                "toFloat": {
                    name: "toFloat",
                    cname: "Daisy::util::toFloat",
                    params: [{ name: "self", type: resolve("Integer") }],
                    returnType: resolve("Float"),
                    isPseudomethod: true
                },
                "toByte": {
                    name: "toByte",
                    cname: "Daisy::util::toByte",
                    params: [{ name: "self", type: resolve("Integer") }],
                    returnType: resolve("Byte"),
                    isPseudomethod: true
                },
            },
            [Primitive.Float]: {
                "toString": {
                    name: "toString",
                    cname: "Daisy::util::toString",
                    params: [{ name: "self", type: resolve("Float") }],
                    returnType: resolve("String"),
                    isPseudomethod: true
                },
                "toInteger": {
                    name: "toInteger",
                    cname: "Daisy::util::toInteger",
                    params: [{ name: "self", type: resolve("Float") }],
                    returnType: resolve("Integer"),
                    isPseudomethod: true
                },
                "toByte": {
                    name: "toByte",
                    cname: "Daisy::util::toByte",
                    params: [{ name: "self", type: resolve("Float") }],
                    returnType: resolve("Byte"),
                    isPseudomethod: true
                },
            },
            [Primitive.Bool]: {
                "toString": {
                    name: "toString",
                    cname: "Daisy::util::toString",
                    params: [{ name: "self", type: resolve("Bool") }],
                    returnType: resolve("String"),
                    isPseudomethod: true
                },
            },
            [Primitive.String]: {
                "split": {
                    name: "split",
                    cname: "Daisy::util::strsplit",
                    params: [{ name: "self", type: resolve("String") }, { name: "delim", type: resolve("String") }],
                    returnType: resolveGeneric("List", resolve("String")),
                    isPseudomethod: true
                },
                "length": {
                    name: "length",
                    cname: "Daisy::util::strlength",
                    params: [{ name: "self", type: resolve("String") }],
                    returnType: resolve("Integer"),
                    isPseudomethod: true
                },
                "slice": {
                    name: "slice",
                    cname: "Daisy::util::strslice",
                    params: [{ name: "self", type: resolve("String") }, { name: "start", type: resolve("Integer") }, { name: "end", type: resolve("Integer") }],
                    minParams: 2,
                    returnType: resolve("String"),
                    isPseudomethod: true
                },
                "indexOf": {
                    name: "indexOf",
                    cname: "Daisy::util::strindexof",
                    params: [{ name: "self", type: resolve("String") }, { name: "find", type: resolve("String") }],
                    returnType: resolve("Integer"),
                    isPseudomethod: true
                },
                "padStart": {
                    name: "padStart",
                    cname: "Daisy::util::strpadstart",
                    params: [{ name: "self", type: resolve("String") }, { name: "length", type: resolve("Integer") }, { name: "fill", type: resolve("String") }],
                    minParams: 2,
                    returnType: resolve("String"),
                    isPseudomethod: true
                },
                "padEnd": {
                    name: "padEnd",
                    cname: "Daisy::util::strpadend",
                    params: [{ name: "self", type: resolve("String") }, { name: "length", type: resolve("Integer") }, { name: "fill", type: resolve("String") }],
                    minParams: 2,
                    returnType: resolve("String"),
                    isPseudomethod: true
                },
                "includes": stringMethod("includes", "Bool", [["find", "String"]]),
                "startsWith": stringMethod("startsWith", "Bool", [["find", "String"]]),
                "endsWith": stringMethod("endsWith", "Bool", [["find", "String"]]),
                "lastIndexOf": stringMethod("lastIndexOf", "Integer", [["find", "String"]]),
                "trim": stringMethod("trim", "String"),
                "trimStart": stringMethod("trimStart", "String"),
                "trimEnd": stringMethod("trimEnd", "String"),
                "toUpperCase": stringMethod("toUpperCase", "String"),
                "toLowerCase": stringMethod("toLowerCase", "String"),
                "replace": stringMethod("replace", "String", [["find", "String"], ["with", "String"]]),
                "replaceAll": stringMethod("replaceAll", "String", [["find", "String"], ["with", "String"]]),
                "repeat": stringMethod("repeat", "String", [["count", "Integer"]]),
                "at": {
                    name: "at",
                    cname: "Daisy::util::strat",
                    params: [{ name: "self", type: resolve("String") }, { name: "i", type: resolve("Integer") }],
                    returnType: resolve("String"),
                    isPseudomethod: true
                },
                "toString": {
                    name: "toString",
                    cname: "Daisy::util::toString",
                    params: [{ name: "self", type: resolve("String") }],
                    returnType: resolve("String"),
                    isPseudomethod: true
                },
                "toInteger": {
                    name: "toInteger",
                    cname: "Daisy::util::toInteger",
                    params: [{ name: "self", type: resolve("String") }],
                    returnType: resolve("Integer"),
                    isPseudomethod: true
                },
                "toFloat": {
                    name: "toFloat",
                    cname: "Daisy::util::toFloat",
                    params: [{ name: "self", type: resolve("String") }],
                    returnType: resolve("Float"),
                    isPseudomethod: true
                },
            },
        },
        "list": {
            "_dataptr": {
                name: "_dataptr",
                cname: "Daisy::util::listptr",
                params: [
                    { name: "self", type: { kind: "any" } }
                ],
                returnType: {kind : "any"}, // @todo cleanup to actual raw buffer type
                isPseudomethod: true
            },
            "length": {
                name: "length",
                cname: "Daisy::util::listlength",
                params: [{ name: "self", type: { kind: "any" } }],
                returnType: resolve("Integer"),
                isPseudomethod: true
            },
            "join": {
                name: "join",
                cname: "Daisy::util::listjoin",
                params: [{ name: "self", type: { kind: "any" } }, { name: "sep", type: resolve("String") }],
                returnType: resolve("String"),
                isPseudomethod: true
            },
            "map": {
                name: "map",
                cname: "Daisy::util::listmap",
                params: [
                    { name: "self", type: { kind: "any" } },
                    { name: "fn", type: { kind: "function", type: { name: "callback", params: [{ name: "item", type: { kind: "any" } }], returnType: { kind: "any" } } } }],
                returnType: { kind: "any" },
                isPseudomethod: true,
                inferReturnType: (_self: Type, lambdaRet: Type) => resolveGeneric("List", lambdaRet)
            },
            // one spawn per item, see Walker.parallelMap
            "parallelMap": {
                name: "parallelMap",
                cname: "Daisy::Threads::parallelMap",
                params: [
                    { name: "self", type: { kind: "any" } },
                    { name: "fn", type: { kind: "function", type: { name: "callback", params: [{ name: "item", type: { kind: "any" } }], returnType: { kind: "any" } } } }],
                returnType: { kind: "any" },
                isPseudomethod: true
            },
            "forEach": {
                name: "forEach",
                cname: "Daisy::util::listfeach",
                params: [
                    { name: "self", type: { kind: "any" } },
                    // the callback's result is ignored, so `lambda(x): spawn f(x)` is fine
                    { name: "fn", type: { kind: "function", type: { name: "callback", params: [{ name: "item", type: { kind: "any" } }], returnType: { kind: "any" } } } }],
                returnType: resolve("None"),
                isPseudomethod: true
            },
            "includes": listMethod("includes", resolve("Bool"), "item"),
            "indexOf": listMethod("indexOf", resolve("Integer"), "item"),
            "lastIndexOf": listMethod("lastIndexOf", resolve("Integer"), "item"),
            "find": {
                ...listMethod("find", { kind: "any" }, "fn"),
                inferReturnTypeFromSelf: (self: Type) => isList(self) ? resolveGeneric("Optional", self.type.itemType) : { kind: "any" }
            },
            "findIndex": listMethod("findIndex", resolve("Integer"), "fn"),
            "some": listMethod("some", resolve("Bool"), "fn"),
            "every": listMethod("every", resolve("Bool"), "fn"),
            "at": {
                ...listMethod("at", { kind: "any" }),
                params: [{ name: "self", type: { kind: "any" } }, { name: "index", type: resolve("Integer") }],
                inferReturnTypeFromSelf: (self: Type) => isList(self) ? self.type.itemType : { kind: "any" }
            },
            "slice": {
                ...listMethod("slice", { kind: "any" }),
                params: [{ name: "self", type: { kind: "any" } }, { name: "start", type: resolve("Integer") }, { name: "end", type: resolve("Integer") }],
                minParams: 2,
                // a new list of the same items, like filter
                inferReturnTypeFromSelf: (self: Type) => isList(self) ? resolveGeneric("List", self.type.itemType) : self
            },
            "reverse": { ...listMethod("reverse", resolve("None")), mutates: true },
            "insert": {
                ...listMethod("insert", resolve("None")),
                params: [{ name: "self", type: { kind: "any" } }, { name: "index", type: resolve("Integer") }, { name: "item", type: { kind: "any" } }],
                mutates: true
            },
            "filter": {
                name: "filter",
                cname: "Daisy::util::listfilter",
                params: [
                    { name: "self", type: { kind: "any" } },
                    { name: "fn", type: { kind: "function", type: { name: "callback", params: [{ name: "item", type: { kind: "any" } }], returnType: { kind: "any" } } } }],
                returnType: { kind: "any" },
                isPseudomethod: true,
                // a new list of the same items: not shared or const like the one filtered
                inferReturnType: (self, _lambdaRet) => isList(self) ? resolveGeneric("List", self.type.itemType) : self
            },
            "reduce": {
                name: "reduce",
                cname: "Daisy::util::listreduce",
                params: [
                    { name: "self", type: { kind: "any" } },
                    { name: "fn", type: { kind: "function", type: { name: "callback", params: [{ name: "acc", type: { kind: "any" } }, { name: "item", type: { kind: "any" } }], returnType: { kind: "any" } } } }],
                returnType: { kind: "any" },
                isPseudomethod: true,
                inferReturnType: (_self, lambdaRet) => lambdaRet
            },
            "sort": {
                name: "sort",
                cname: "Daisy::util::listsort",
                mutates: true,
                params: [
                    { name: "self", type: { kind: "any" } },
                    { name: "fn", type: { kind: "function", type: { name: "comparator", params: [{ name: "a", type: { kind: "any" } }, { name: "b", type: { kind: "any" } }], returnType: { kind: "any" } } } }],
                minParams: 1,
                returnType: resolve("None"),
                isPseudomethod: true
            },
            "push": {
                name: "push",
                cname: "Daisy::util::listpush",
                mutates: true,
                params: [{ name: "self", type: { kind: "any" } }, { name: "item", type: { kind: "any" } }],
                returnType: resolve("None"),
                isPseudomethod: true
            },
            "pop": {
                name: "pop",
                cname: "Daisy::util::listpop",
                mutates: true,
                params: [{ name: "self", type: { kind: "any" } }],
                returnType: { kind: "any" },
                isPseudomethod: true,
                inferReturnTypeFromSelf: (self: Type) => isList(self) ? self.type.itemType : { kind: "any" }
            },
            "next": {
                name: "next",
                cname: "Daisy::Threads::nextOf",
                mutates: true,
                params: [{ name: "self", type: { kind: "any" } }],
                returnType: { kind: "any" },
                isPseudomethod: true,
                inferReturnTypeFromSelf: (self: Type) => {
                    const item = isList(self) ? self.type.itemType : undefined;
                    // a channel: the future of the next message from any of them
                    if (item && isClass(item) && item.type.builtin === "Channel") return item.type.methods!.receive.returnType;
                    if (!item || !isClass(item) || item.type.builtin !== "Handler") {
                        throw new DSError(`'next' is only for lists of handlers (results of "spawn") or of channels`);
                    }
                    return item;
                }
            },
            "pushFront": {
                name: "pushFront",
                cname: "Daisy::util::listpushFront",
                mutates: true,
                params: [{ name: "self", type: { kind: "any" } }, { name: "item", type: { kind: "any" } }],
                returnType: resolve("None"),
                isPseudomethod: true
            },
            "popFront": {
                name: "popFront",
                cname: "Daisy::util::listpopFront",
                mutates: true,
                params: [{ name: "self", type: { kind: "any" } }],
                returnType: { kind: "any" },
                isPseudomethod: true,
                inferReturnTypeFromSelf: (self: Type) => isList(self) ? self.type.itemType : { kind: "any" }
            },
            // check and take in one locked step: `while(let job = queue.tryPopFront()):`
            "tryPop": {
                name: "tryPop",
                cname: "Daisy::util::listtryPop",
                mutates: true,
                params: [{ name: "self", type: { kind: "any" } }],
                returnType: { kind: "any" },
                isPseudomethod: true,
                inferReturnTypeFromSelf: (self: Type) => isList(self) ? resolveGeneric("Optional", self.type.itemType) : { kind: "any" }
            },
            "tryPopFront": {
                name: "tryPopFront",
                cname: "Daisy::util::listtryPopFront",
                mutates: true,
                params: [{ name: "self", type: { kind: "any" } }],
                returnType: { kind: "any" },
                isPseudomethod: true,
                inferReturnTypeFromSelf: (self: Type) => isList(self) ? resolveGeneric("Optional", self.type.itemType) : { kind: "any" }
            },
            [cppName("delete")]: {
                name: "delete",
                cname: "Daisy::util::listdelete",
                mutates: true,
                params: [{ name: "self", type: { kind: "any" } }, { name: "index", type: resolve("Integer") }],
                returnType: resolve("None"),
                isPseudomethod: true
            },
            "resize": {
                name: "resize",
                cname: "Daisy::util::listresize",
                mutates: true,
                params: [{ name: "self", type: { kind: "any" } }, { name: "size", type: resolve("Integer") }],
                returnType: resolve("None"),
                isPseudomethod: true
            }
        }
    }

    export function getProperties(type: Type): MarkedTypes
    {
        if(type.kind != 'struct' && type.kind != 'class')
        {
            throw new DSError(`Type "${StringifyType(type)}" does not have any properties`)
        }
        else
        {
            return type.type.properties;
        }
    }

    // a member the map has itself: `x.constructor` must not find Object.prototype's
    export function own<T>(map: Record<string, T> | undefined, key: string): T | undefined {
        return map && Object.hasOwn(map, key) ? map[key] : undefined;
    }

    export function declare(name: string, type: Type) {
        _declared[name] = type;
    }

    export function reset() { // @todo cleanup
        for (const key of Object.keys(_declared)) {
            if (!["Integer", "Int", "String", "Float", "Bool", "None", "Byte"].includes(key)) {
                delete _declared[key];
            }
        }

        for( const p of Object.entries(_autoCasts))
        {
            _declared[p[0]].autoCasts = p[1];
        }
    }

    export function isBuiltinName(name: string): boolean {
        return Object.hasOwn(_declared, name) || Object.hasOwn(_generics, name);
    }

    export function resolve(name: string): Type {
        // own keys only: `constructor` must not find Object.prototype
        const resolved = Object.hasOwn(_declared, name) ? _declared[name] : undefined;
        // console.log("RESOLVED", resolved, !resolved)
        if (!resolved) {
            if (Object.hasOwn(_generics, name)) {
                throw new DSError(`Type '${name}' needs type arguments, as in '${name}<Int>'`);
            }
            // @todo fix unknown
            return { kind: "struct", type: { name, properties: {} } };
            // throw new Error("Unknown type!")
        }
        return resolved;
    }

    export function resolveGeneric(name: string, t: Type, line?: number): Type {
        const resolved = Object.hasOwn(_generics, name) ? _generics[name](t) : undefined;
        if (!resolved) {
            if (Object.hasOwn(_declared, name)) throw new DSError(`Type '${name}' takes no type arguments`, line);
            throw new DSError(`Unable to resolve generic "${name}" with type "${StringifyType(t)}"`, line);
        }
        return { ...resolved, typeArgs: [t], retype: ([arg]: Type[]) => resolveGeneric(name, arg) };
    }

    export function typeParamRef(param: TypeParam): Type {
        return { kind: "struct", type: { name: param.pack ? `${param.name}...` : param.name, properties: {} }, pureCppClass: true, typeParam: param };
    }

    // A generic class or type with its arguments filled in
    export function instantiate(base: Type, args: Type[], line?: number): Type {
        const decl = (base as Extract<Type, { kind: "class" | "struct" }>).type;
        const what = base.kind === "class" ? "Class" : "Type";
        const params = decl.typeParams!;
        const packed = params.at(-1)!.pack;
        const fixed = params.length - (packed ? 1 : 0);
        if (args.length < fixed || (!packed && args.length > fixed)) {
            throw new DSError(`${what} '${decl.name}' expects ${packed ? "at least " : ""}${fixed} type arguments, got ${args.length}`, line);
        }
        args = args.map((a, i) => {
            const { sharedSlot, unsetSlot } = params[i] ?? {};
            // T passed on to another generic takes its rules with it
            if (a.typeParam) {
                if (sharedSlot) a.typeParam.sharedSlot = true;
                if (unsetSlot) a.typeParam.unsetSlot = unsetSlot;
                return a;
            }
            if ((!sharedSlot && !unsetSlot) || !isUserClass(a)) return a;
            const cannot = `'${params[i].name}' of '${decl.name}' cannot be the class '${StringifyType(a)}'`;
            if (unsetSlot) throw new DSError(`${cannot}: the shared field ${unsetSlot} would be empty, the constructor must set it on every path, before anything uses it`, line);
            if (a.kind === "class" && a.type.local) throw new DSError(`${cannot}: it fills a shared field, and a local class stays on one thread`, line);
            // the objects a shared field holds are shared ones
            return { ...a, sharedObject: true };
        });
        const name = `${decl.name}<${args.map(toCpp).join(", ")}>`;
        const rebuild = { typeArgs: args, retype: (next: Type[]) => instantiate(base, next, line) };
        if (base.kind === "struct") {
            // read on demand: a type can mention itself before its fields are all known
            const struct: Struct = { name, get properties() {
                const bound = bind(params, args);
                return Object.fromEntries(Object.entries(base.type.properties).map(([k, v]) => [k, substitute(v, bound)]));
            } };
            return { kind: "struct", type: struct, ...rebuild };
        }
        return { kind: "class", type: { ...(decl as Class), name, typeParams: undefined, generic: decl as Class }, ...rebuild };
    }

    function bind(params: TypeParam[], args: Type[]): Map<string, Type[]> {
        return new Map(params.map((p, i) => [p.name, p.pack ? args.slice(i) : [args[i]]]));
    }

    // Replaces type parameters with the arguments bound to them
    export function substitute(type: Type, bound: Map<string, Type[]>): Type {
        let result: Type;
        if (type.typeParam) {
            result = bound.get(type.typeParam.name)![0];
        } else if (type.typeArgs) {
            result = type.retype!(substituteList(type.typeArgs, bound));
        } else if (isFunction(type)) {
            const params = type.type.params.flatMap(p => substituteList([p.type], bound).map(t => ({ name: p.name, type: t })));
            result = { ...type, type: { ...type.type, params, returnType: substitute(type.type.returnType, bound) } };
        } else {
            return type;
        }
        const { wrapType, const: isConst } = type;
        return { ...result, ...(wrapType && { wrapType }), ...(isConst && { const: isConst }) };
    }

    // a variadic parameter expands to all of its arguments
    function substituteList(types: Type[], bound: Map<string, Type[]>): Type[] {
        return types.flatMap(t => t.typeParam?.pack ? bound.get(t.typeParam.name)! : [substitute(t, bound)]);
    }

    // A method signature as seen on an object of an instantiated generic class
    export function bindMethod(object: Type, method: Function): Function {
        const generic = isClass(object) ? object.type.generic : undefined;
        if (!generic) return method;
        const bound = bind(generic.typeParams!, object.typeArgs!);
        return {
            ...method,
            params: method.params.map(p => ({ ...p, type: substitute(p.type, bound) })),
            returnType: substitute(method.returnType, bound)
        };
    }

    export function isPrimitive(type: Type): type is { kind: "primitive"; type: Primitive } {
        return type.kind === "primitive";
    }

    export function isInteger(type: Type): boolean {
        return isPrimitive(type) && type.type === Primitive.Integer;
    }

    export function isFloat(type: Type): boolean {
        return isPrimitive(type) && type.type === Primitive.Float;
    }

    export function isList(type: Type): type is { kind: "list"; type: List } {
        return type.kind === "list";
    }

    export function isStruct(type: Type): type is { kind: "struct"; type: Struct } {
        return type.kind === "struct";
    }

    export function isAny(type: Type): type is { kind: "any" } {
        return type.kind === "any";
    }

    export function isClass(type: Type): type is { kind: "class"; type: Class } {
        return type.kind === "class";
    }

    export function isOptional(type: Type): boolean {
        return builtin(type) === "Optional";
    }

    // trailing Optional parameters can be left out, they are then empty
    export function minParams(func: Function): number {
        if (func.minParams !== undefined) return func.minParams;
        let n = func.params.length;
        while (n > 0 && (func.params[n - 1].defaultValue !== undefined || isOptional(func.params[n - 1].type))) n--;
        return n;
    }

    export function isUserClass(type: Type): boolean {
        return isClass(type) && !!type.type.isUserClass;
    }

    export function isFunction(type: Type): type is { kind: "function"; type: Function } {
        return type.kind === "function";
    }

    export function wrapTypeTrinary(type: DTypes.Type, args: {local: string, shared: string, none: string}): string // :P
{
    return (type.wrapType == "local"? args.local : (type.wrapType == "shared"? args.shared : args.none));
}

    // `A | B`: a value that holds one of these
    export function isUnion(type: Type): boolean {
        return builtin(type) === "Union";
    }

    // what a union can hold: values that nothing else refers to once copied
    function isPlainData(type: Type): boolean {
        if (type.wrapType || type.unsafe) return false;
        if (isPrimitive(type)) return type.type !== Primitive.None;
        if (isStruct(type)) return !type.pureCppClass && !type.typeParam && Object.values(type.type.properties).every(isPlainData);
        return isUnion(type);
    }

    export function union(members: Type[], line?: number): Type {
        const named = new Map<string, Type>();
        const isNone = (t: Type) => isPrimitive(t) && t.type === Primitive.None;
        if (members.some(isNone)) {
            const [other, ...more] = members.filter(t => !isNone(t));
            const name = !other || more.length ? undefined : isStruct(other) ? other.type.name : isPrimitive(other) ? String(other.type).replace('Integer', 'Int') : undefined;
            throw new DSError(`None cannot be in a union${name ? `, use '${name}?' for a value that may be None` : ""}`, line);
        }
        // a union named by a type alias brings its members
        for (const member of members.flatMap(m => isUnion(m) ? m.typeArgs! : [m])) {
            const { const: _const, ...plain } = member;
            if (!isPlainData(plain as Type)) throw new DSError(`A union holds numbers, Bool, String and structs made of those: no lists, class objects, functions or shared values`, line);
            named.set(isStruct(member) ? member.type.name : toCpp(plain as Type), plain as Type);
        }
        if (named.size < 2) throw new DSError(`A union needs at least two different types`, line);
        // one order, so that `Int | String` and `String | Int` are the same type
        const sorted = [...named.keys()].sort().map(k => named.get(k)!);
        return { kind: "class", type: { builtin: "Union", name: `Daisy::Union<${sorted.map(toCpp).join(", ")}>`, properties: {}, methods: {} }, typeArgs: sorted };
    }

    export function toCpp(type: Type): string {
        if (isPrimitive(type)) {
            if (type.wrapType === "shared") {
                const sharedMap: Record<string, string> = {
                    [Primitive.Integer]: SharedPrimitive.Integer,
                    [Primitive.String]: SharedPrimitive.String,
                    [Primitive.Float]: SharedPrimitive.Float,
                    [Primitive.Bool]: SharedPrimitive.Bool,
                    [Primitive.Byte]: SharedPrimitive.Byte
                };
                return sharedMap[type.type] || type.type;
            }
            return type.type;
        }
        if (isList(type)) {
            const inner = toCpp(type.type.itemType);
            return wrapTypeTrinary(type, {
                local: `Daisy::LocalList<${inner}>`,
                shared: `Daisy::SharedList<${inner}>`,
                none: `Daisy::LocalList<${inner}>`
            });
        }
        if (isStruct(type)) {
            if ((type.typeParam || type.pureCppClass) && type.wrapType === "shared") return `Daisy::_Shared<${type.type.name}>`;
            if (type.pureCppClass) return type.type.name;
            return wrapTypeTrinary(type, {
                local: `Daisy::_Local<${type.type.name}>`,
                none: `Daisy::_Local<${type.type.name}>`,
                shared: `Daisy::_Shared<${type.type.name}>`,
            })
        }
        if (isClass(type)) {
            if (type.type.isUserClass) return `std::shared_ptr<${type.type.name}>`;
            if (isOptional(type) && type.wrapType === "shared") return `Daisy::_Shared<${type.type.name}>`;
            return type.type.name;
        }
        if (isFunction(type)) {
            const ret = toCpp(type.type.returnType);
            const params = type.type.params.map(p => toCpp(p.type)).join(', ');
            return `std::function<${ret}(${params})>`;
        }
        return "auto";
    }

    export function toCppTypedValue(value: TypedValue, reference: boolean = false): string {
        // an unsafe parameter is the caller's own handle
        // shortcut: dangles if the argument is a list item and that list is resized during the call, pass the handle by value if that bites
        return `${value.type.const ? "const " : ""}${toCpp(value.type)}${reference || value.type.unsafe ? "&" : ""} ${value.name}`;
    }

    const LIST_FLAGS: Record<string, Pick<Function, "callback" | "takesItem" | "handsOut">> = {
        map: { callback: "indexed" }, filter: { callback: "indexed" }, forEach: { callback: "indexed" },
        find: { callback: "predicate" }, findIndex: { callback: "predicate" }, some: { callback: "predicate" }, every: { callback: "predicate" },
        reduce: { callback: "immediate" }, sort: { callback: "immediate" },
        push: { takesItem: "stores" }, pushFront: { takesItem: "stores" }, insert: { takesItem: "stores" },
        includes: { takesItem: "searches" }, indexOf: { takesItem: "searches" }, lastIndexOf: { takesItem: "searches" },
        at: { handsOut: true }, slice: { handsOut: true },
    };
    for (const [name, flags] of Object.entries(LIST_FLAGS)) Object.assign((_pseudoMethods.list as MarkedFunctions)[name], flags);

    export function getPseudomethods(type: Type): MarkedFunctions | undefined {
        if (type.kind == "any") {
            return undefined;
        }
        else if (type.kind == "primitive") {
            return _pseudoMethods[type.kind][type.type] as MarkedFunctions;
        }
        else {
            return _pseudoMethods[type.kind] as MarkedFunctions;
        }
    }
}

// a type as it is written in Floral, for messages and the editor
export function StringifyType(type: DTypes.Type): string {
    let res = "";
    if (DTypes.isPrimitive(type)) res = type.type === DTypes.Primitive.None ? "None" : type.type.replace('Daisy::', '').replace('Integer', 'Int');
    if (DTypes.isList(type)) res = `List<${StringifyType(type.type.itemType)}>`;
    if (DTypes.isClass(type)) res = DTypes.isFuture(type) ? "Future<String>" : DTypes.isOptional(type) ? `${StringifyType(type.typeArgs![0])}?`
        // a generic is named in C++ (`Integer`): rebuild it from its arguments
        : type.typeArgs ? `${type.type.builtin ?? type.type.name.replace(/<.*/, '')}<${type.typeArgs.map(StringifyType).join(', ')}>`
        : type.type.name;
    // what a channel's receive() gives
    if (DTypes.isClass(type) && type.type.builtin === "ChannelFuture") res = `Future<${StringifyType(type.type.methods!.await.returnType.typeArgs![0])}>`;
    if (DTypes.isStruct(type)) res = type.type.name;
    if (DTypes.isUnion(type)) res = type.typeArgs!.map(StringifyType).join(" | ");
    if (DTypes.isAny(type)) res = 'any';
    if (type.kind === 'function') {
        const params = type.type.params.map(p => StringifyType(p.type)).join(', ');
        res = `(${params}) -> ${StringifyType(type.type.returnType)}`;
    }

    const wasFound = res != "";

    if (type.wrapType === "shared") {
        res = "shared " + res
    }

    // console.log(res, type)

    return wasFound? res : JSON.stringify(type);
}
