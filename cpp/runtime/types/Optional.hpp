#pragma once

#include <memory>
#include <stdexcept>
#include <string>

#include "Local.hpp"

namespace Daisy {

template <typename T> struct Optional;
template <typename T> Optional<std::shared_ptr<T>> shareObject(Optional<std::shared_ptr<T>> value);

// T? in Bud. A shared_ptr so a class can hold an Optional of itself.
// Copied like a _Local handle: a copy shares the value, except while spawn() copies (see _Copying).
// Where Bud needs its own copy, the generator emits deepCopy, which handles Optional too
template <typename T>
struct Optional {
    using value_type = T;
    std::shared_ptr<T> ptr;

    Optional() = default; // None
    Optional(const T &value) : ptr(_makeShared<T>(value)) {}
    Optional(Optional &&other) noexcept : ptr(std::move(other.ptr)) {}
    Optional(const Optional &other) : ptr(other.ptr) { if (_threadCopies && ptr) detach(); }
    Optional &operator=(Optional &&other) noexcept { ptr = std::move(other.ptr); return *this; }
    Optional &operator=(const Optional &other) { ptr = Optional(other).ptr; return *this; }

    bool hasValue() const { return ptr != nullptr; }

    // x! in Bud: a reference, so x!.push(1) changes the value inside
    // name: the variable in `name!`, a C string from the generator. Turned into text only when it throws
    template <typename N = const char *> T &get(const N &name = "value") const
    {
        if (!ptr) throw std::runtime_error(std::string(name) + "! on an empty Optional");
        return *ptr;
    }

    T valueOr(const T &fallback) const { return ptr ? *ptr : fallback; }

    // a struct's T? fields: equal when both are None or both hold equal values
    friend bool operator==(const Optional &a, const Optional &b) { return a.ptr == b.ptr || (a.ptr && b.ptr && *a.ptr == *b.ptr); }

  private:
    // as _Local::detach: one copy per original, and copying T detaches the handles inside it
    void detach()
    {
        auto [entry, fresh] = _threadCopies->try_emplace(ptr.get());
        if (!fresh) {
            ptr = std::static_pointer_cast<T>(entry->second);
            return;
        }
        auto original = std::move(ptr);
        ptr = _makeShared<T>(*original);
        entry->second = ptr;
    }
};

// `Node?` of a class object: the object's own pointer says whether there is one, no box around it.
// Same as the box from Floral, where x! cannot be assigned
template <typename T>
struct Optional<std::shared_ptr<T>> {
    using value_type = std::shared_ptr<T>;
    mutable std::shared_ptr<T> ptr; // mutable: get() gives a reference, as the boxed Optional does

    Optional() = default; // None
    Optional(const std::shared_ptr<T> &object) : ptr(object) {}

    bool hasValue() const { return ptr != nullptr; }

    template <typename N = const char *> std::shared_ptr<T> &get(const N &name = "value") const
    {
        if (!ptr) throw std::runtime_error(std::string(name) + "! on an empty Optional");
        return ptr;
    }

    std::shared_ptr<T> valueOr(const std::shared_ptr<T> &fallback) const { return ptr ? ptr : fallback; }

    friend bool operator==(const Optional &a, const Optional &b) { return a.ptr == b.ptr; }
};

// `shared Dog? x = Dog()`: marks the object inside, see shareObject in Channel.hpp
template <typename T> Optional<std::shared_ptr<T>> shareObject(Optional<std::shared_ptr<T>> value)
{
    if (value.ptr) _share(value.get()->_daisyLock);
    return value;
}

} // namespace Daisy
