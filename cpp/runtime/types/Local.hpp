#pragma once

#include <map>
#include <memory>
#include <vector>

#include "../threading/Channel.hpp"
#include "Types.hpp"

namespace Daisy {
template <typename T> class _Local {

    std::shared_ptr<T> ptr;

  public:
    _Local() : ptr(std::make_shared<T>()) {}
    _Local(T value) : ptr(std::make_shared<T>(std::move(value))) {}
    _Local(_Local &&other) noexcept : ptr(std::move(other.ptr)) {}
    _Local(const _Local &other) : ptr(other.ptr) {}
    _Local &operator=(_Local &&other) noexcept { ptr = std::move(other.ptr); return *this; }
    _Local &operator=(const _Local &other) { ptr = other.ptr; return *this; }

    _Local copyOnThread() const
    {
        _Local l;
        l.ptr = std::make_shared<T>(*ptr);
        return l;
    }

    T &get() { return *ptr; }
    const T &get() const { return *ptr; }
};

template <typename T> using LocalList = _Local<List<T>>;

template <typename T> struct _IsList : std::false_type {};
template <typename T> struct _IsList<List<T>> : std::true_type {};

// Copies a value together with every list and struct nested in it
// `seen` maps an original handle to its copy, so a struct that contains itself terminates
template <typename T> T deepCopy(const T &v, std::map<const void *, std::shared_ptr<void>> &seen)
{
    if constexpr (requires { v.copyOnThread(); }) {
        auto found = seen.find(&v.get());
        if (found != seen.end()) return *std::static_pointer_cast<T>(found->second);
        auto copy = std::make_shared<T>();
        seen[&v.get()] = copy;
        copy->get() = deepCopy(v.get(), seen);
        return *copy;
    }
    else if constexpr (_IsList<T>::value) {
        T copy;
        copy.reserve(v.size());
        for (const auto &item : v)
            copy.push_back(deepCopy<typename T::value_type>(item, seen));
        return copy;
    }
    else {
        T copy = v;
        // user structs, see Generator.Types.createStruct
        if constexpr (requires { copy._daisyEachField([](auto &) {}); })
            copy._daisyEachField([&](auto &field) { field = deepCopy(field, seen); });
        return copy;
    }
}

template <typename T> T deepCopy(const T &v)
{
    std::map<const void *, std::shared_ptr<void>> seen;
    return deepCopy(v, seen);
}

} // namespace Daisy