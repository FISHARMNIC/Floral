// Names that are ordinary in Floral but reserved in C++ get a suffix as they are lexed, so the generated code compiles.
// Floral keywords have their own tokens and never arrive here
const RESERVED = new Set(("alignas alignof and and_eq asm auto bitand bitor bool case char char8_t char16_t char32_t compl concept "
    + "consteval constexpr constinit const_cast co_await co_return co_yield decltype default delete do double dynamic_cast enum "
    + "explicit extern float for friend goto inline int long mutable namespace new noexcept not not_eq nullptr operator or or_eq "
    + "private protected public register reinterpret_cast requires short signed sizeof static static_assert static_cast switch "
    + "template this thread_local throw typedef typeid typename union unsigned using virtual void volatile wchar_t xor xor_eq").split(" "));

export const KEYWORD_SUFFIX = "_DaisyKw";

export const cppName = (name: string) => RESERVED.has(name) ? name + KEYWORD_SUFFIX : name;

// the name as it was written, for messages and printing
export const sourceName = (text: string) => text.replaceAll(KEYWORD_SUFFIX, "");

// `import A, B from <lib>` has no alias of its own: the module gets this one, for the names to refer to
export const fromAlias = (importPath: string) => '_from_' + importPath.replace(/^<|>$/g, '').replace(/.*\//, '').replace(/\.bud$/, '').replace(/\W/g, '_');
