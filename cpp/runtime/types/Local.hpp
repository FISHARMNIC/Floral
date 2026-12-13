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

template <typename T> class _Local {

    std::shared_ptr<T> ptr;

  public:
    _Local() : ptr(std::make_shared<T>()) {}
    _Local(T value) : ptr(std::make_shared<T>(std::move(value))) {}
    _Local(_Local &&other) noexcept : ptr(std::move(other.ptr)) {}
    _Local(const _Local &other) : ptr(other.ptr) { if (_threadCopies) detach(); }
    _Local &operator=(_Local &&other) noexcept { ptr = std::move(other.ptr); return *this; }
    _Local &operator=(const _Local &other) { ptr = _Local(other).ptr; return *this; }

    T &get() { return *ptr; }
    const T &get() const { return *ptr; }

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
        ptr = std::make_shared<T>();
        entry->second = ptr;
        *ptr = *original;
    }
};

template <typename T> using LocalList = _Local<List<T>>;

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
        auto copy = std::make_shared<T>();
        seen[&v.get()] = copy;
        copy->get() = deepCopy(v.get(), seen);
        return *copy;
    }
    else if constexpr (_IsOptional<T>::value) {
        T copy;
        if (v.ptr) copy.ptr = std::make_shared<typename T::value_type>(deepCopy(*v.ptr, seen));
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

} // namespace Daisy