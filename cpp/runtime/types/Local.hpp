#pragma once

#include <map>
#include <memory>
#include <vector>

#include "../threading/Channel.hpp"
#include "Types.hpp"

namespace Daisy {

// Set while spawn() copies a value for a new thread: copying a handle then copies its data, also handles
// captured by lambdas. Maps an original to its copy, so a struct that contains itself terminates
inline thread_local std::map<const void *, std::shared_ptr<void>> *_threadCopies = nullptr;

// While one is alive, copies on this thread detach handles
struct _Copying {
    std::map<const void *, std::shared_ptr<void>> copies;
    std::map<const void *, std::shared_ptr<void>> *before = _threadCopies;
    _Copying() { _threadCopies = &copies; }
    ~_Copying() { _threadCopies = before; }
};

// set while copy() of a value holding class objects runs: deepCopy then copies the objects too, and shared values
inline thread_local bool _copyingObjects = false;
template <typename T> auto NewShared(const T &value); // see Shared.hpp

// set once a thread's block cache is destroyed: later frees go to the heap. Not a member of the cache, the
// compiler may drop a write a destructor makes to its own object
inline thread_local bool _blocksClosed = false;

// Lists, structs and T? live on the heap and are often made and dropped in a loop (a struct per pixel), where
// malloc and free dominate. Each thread keeps the blocks it freed, per size, and reuses them
template <std::size_t Size> struct _Blocks {
    void *items[32];
    int count = 0;
    int padded = 0;      // blocks given a whole cache line so far
    ~_Blocks()
    {
        _blocksClosed = true;
        while (count) ::operator delete(items[--count]);
    }
    static _Blocks &mine()
    {
        static thread_local _Blocks blocks;
        return blocks;
    }
};

template <typename T> struct _Reuse {
    using value_type = T;
    _Reuse() = default;
    template <typename U> _Reuse(const _Reuse<U> &) {}
    T *allocate(std::size_t n) // allocate_shared only asks for one
    {
        auto &blocks = _Blocks<sizeof(T)>::mine();
        if (n == 1 && !_blocksClosed && blocks.count) return static_cast<T *>(blocks.items[--blocks.count]);
        // A loop's temporaries keep reusing the first blocks their thread asked for. Those get a cache line
        // each (128 bytes on Apple silicon): two threads writing reference counts in one line run many times slower
        std::size_t bytes = n * sizeof(T);
        if (blocks.padded < 64 && bytes < 128) ++blocks.padded, bytes = 128;
        return static_cast<T *>(::operator new(bytes));
    }
    void deallocate(T *p, std::size_t n)
    {
        auto &blocks = _Blocks<sizeof(T)>::mine();
        if (n == 1 && !_blocksClosed && blocks.count < 32) blocks.items[blocks.count++] = p;
        else ::operator delete(p);
    }
    bool operator==(const _Reuse &) const { return true; }
};

template <typename T, typename... Args> std::shared_ptr<T> _makeShared(Args &&...args)
{
    static_assert(alignof(T) <= __STDCPP_DEFAULT_NEW_ALIGNMENT__);
#if __has_feature(address_sanitizer)
    return std::make_shared<T>(std::forward<Args>(args)...); // --sanitize must see every free
#else
    return std::allocate_shared<T>(_Reuse<T>(), std::forward<Args>(args)...);
#endif
}

template <typename T> class _Local {

    std::shared_ptr<T> ptr;

  public:
    _Local() : ptr(_makeShared<T>()) {}
    _Local(T value) : ptr(_makeShared<T>(std::move(value))) {}
    _Local(_Local &&other) noexcept : ptr(std::move(other.ptr)) {}
    _Local(const _Local &other) : ptr(other.ptr) { if (_threadCopies) detach(); }
    _Local &operator=(_Local &&other) noexcept { ptr = std::move(other.ptr); return *this; }
    _Local &operator=(const _Local &other) { ptr = _Local(other).ptr; return *this; }

    T &get() { return *ptr; }
    const T &get() const { return *ptr; }
    bool unique() const { return ptr.use_count() == 1; }

    // == in Bud compares values, so a struct's list or struct fields compare by their contents
    friend bool operator==(const _Local &a, const _Local &b) { return a.ptr == b.ptr || *a.ptr == *b.ptr; }

  private:
    void detach()
    {
        auto [entry, fresh] = _threadCopies->try_emplace(ptr.get());
        if (!fresh) {
            ptr = std::static_pointer_cast<T>(entry->second);
            return;
        }
        auto original = std::move(ptr);
        ptr = _makeShared<T>();
        entry->second = ptr;
        *ptr = *original;
    }
};

template <typename T> using LocalList = _Local<List<T>>;

// `a + b`. A part is a list handle, or a plain list that was just copied out of a shared one.
// Items of a temporary nobody else holds are moved, all others copied
template <typename T, typename P> void listinsert(List<T> &out, P &&part)
{
    auto &items = [&]() -> auto & {
        if constexpr (requires { part.get(); }) return part.get();
        else return part;
    }();
    bool temporary = !std::is_lvalue_reference_v<P>;
    if constexpr (requires { part.unique(); }) temporary = temporary && part.unique();
    if (temporary) out.insert(out.end(), std::make_move_iterator(items.begin()), std::make_move_iterator(items.end()));
    else out.insert(out.end(), items.begin(), items.end());
}

template <typename P> std::size_t _listsize(const P &part)
{
    if constexpr (requires { part.get(); }) return part.get().size();
    else return part.size();
}

template <typename T, typename... P> _Local<List<T>> listconcat(P &&...parts)
{
    List<T> out;
    out.reserve((_listsize(parts) + ...));
    (listinsert(out, std::forward<P>(parts)), ...);
    return _Local<List<T>>(std::move(out));
}

// `a = a + b`: appends in place when nothing else refers to a's list (and no part is it), which nobody can tell
// apart from building a new one. No reserve: growth has to stay geometric
template <typename T, typename... P> _Local<List<T>> &listappend(_Local<List<T>> &a, P &&...parts)
{
    auto isSelf = [&](const auto &part) {
        if constexpr (requires { part.get(); }) return static_cast<const void *>(&part.get()) == &a.get();
        else return false;
    };
    if (a.unique() && !(isSelf(parts) || ...)) (listinsert(a.get(), std::forward<P>(parts)), ...);
    else a = listconcat<T>(a, std::forward<P>(parts)...);
    return a;
}

// A spawn argument for an `unsafe` parameter: the new thread gets the caller's own data, not a copy
template <typename L> struct _Alias {
    L handle;
    explicit _Alias(const L &from) : handle(keep(from)) {}
    _Alias(const _Alias &other) : handle(keep(other.handle)) {}
    _Alias(_Alias &&) = default;
    operator L &() { return handle; }

  private:
    static L keep(const L &from)
    {
        auto copying = _threadCopies;
        _threadCopies = nullptr;
        L same(from);
        _threadCopies = copying;
        return same;
    }
};
template <typename L> _Alias<L> alias(const L &from) { return _Alias<L>(from); }

template <typename T> struct _IsList : std::false_type {};
template <typename T> struct _IsList<List<T>> : std::true_type {};
template <typename T> struct _IsLocal : std::false_type {};
template <typename T> struct _IsLocal<_Local<T>> : std::true_type {};
template <typename T> struct Optional; // see Optional.hpp
template <typename T> struct _IsOptional : std::false_type {};
template <typename T> struct _IsOptional<Optional<T>> : std::true_type {};

// holds no handle, so a plain copy is already a deep one (a list of numbers is then one memcpy)
template <typename T> inline constexpr bool _isFlat = std::is_arithmetic_v<T> || std::is_same_v<T, String> || std::is_same_v<T, Complex>;
template <typename T> inline constexpr bool _isFlat<List<T>> = _isFlat<T>;

// Copies a value together with every list and struct nested in it
// `seen` maps an original handle to its copy, so a struct that contains itself terminates
template <typename T> T deepCopy(const T &v, std::map<const void *, std::shared_ptr<void>> &seen)
{
    if constexpr (_isFlat<T>) return v;
    else if constexpr (_IsLocal<T>::value) {
        auto found = seen.find(&v.get());
        if (found != seen.end()) return *std::static_pointer_cast<T>(found->second);
        auto copy = _makeShared<T>();
        seen[&v.get()] = copy;
        copy->get() = deepCopy(v.get(), seen);
        return *copy;
    }
    else if constexpr (_IsOptional<T>::value) {
        T copy;
        // an object's Optional holds the object's pointer, any other a box around the value
        if constexpr (requires { typename T::value_type::element_type; }) { if (v.ptr) copy.ptr = deepCopy(v.ptr, seen); }
        else if (v.ptr) copy.ptr = _makeShared<typename T::value_type>(deepCopy(*v.ptr, seen));
        return copy;
    }
    else if constexpr (_IsList<T>::value) {
        T copy;
        copy.reserve(v.size());
        for (const auto &item : v)
            copy.push_back(deepCopy<typename T::value_type>(item, seen));
        return copy;
    }
    // user structs, see Generator.Types.createStruct
    else if constexpr (requires(T &s) { s._daisyEachField([](auto &) {}); }) {
        T copy = v;
        copy._daisyEachField([&](auto &field) { field = deepCopy(field, seen); });
        return copy;
    }
    // a class object is a reference, except to copy(), see Generator.Types.createClass
    else if constexpr (requires { v->_daisyClone(seen); }) {
        if (!_copyingObjects || !v) return v;
        auto found = seen.find(v.get());
        return std::static_pointer_cast<typename T::element_type>(found != seen.end() ? found->second : v->_daisyClone(seen));
    }
    else if constexpr (requires { v->with([](auto &) {}); }) {
        if (!_copyingObjects) return v;
        auto value = v->with([&](auto &held) { return deepCopy(held, seen); });
        _copyingObjects = false; // NewShared copies once more, the objects are new already
        auto made = NewShared(value);
        _copyingObjects = true;
        return made;
    }
    // a shared number
    else if constexpr (requires { v->set(v->get()); }) return _copyingObjects ? NewShared(v->get()) : v;
    else {
        _Copying copying; // a function's captured lists and structs are reachable only through its copy
        return T(v);
    }
}

template <typename T> T deepCopy(const T &v)
{
    if constexpr (_isFlat<T>) return v;
    std::map<const void *, std::shared_ptr<void>> seen;
    return deepCopy(v, seen);
}

// `copy(x)` where x holds class objects
template <typename T> T copyObjects(const T &v)
{
    struct Copying {
        Copying() { _copyingObjects = true; }
        ~Copying() { _copyingObjects = false; }
    } copying;
    std::map<const void *, std::shared_ptr<void>> seen;
    return deepCopy(v, seen);
}

template <typename T> void _copyField(T &to, const T &from, std::map<const void *, std::shared_ptr<void>> &seen)
{
    if constexpr (std::is_copy_assignable_v<T>) to = deepCopy(from, seen);
}

} // namespace Daisy