#pragma once
#include <atomic>

namespace Daisy {

// A `restricted` Int, Float, Bool or Byte. Its one writer and its readers on other threads never see a torn or
// stale value, and the compiler cannot cache it. Reads are generated as `.load()`, so code around it sees a T
template <typename T> struct Atomic {
    std::atomic<T> value;
    Atomic() : value(T{}) {}
    Atomic(T v) : value(v) {}
    // a lambda capture or a copied object takes the current value
    Atomic(const Atomic &other) : value(other.load()) {}
    Atomic &operator=(T v) { value.store(v); return *this; }
    Atomic &operator=(const Atomic &other) { value.store(other.load()); return *this; }
    T load() const { return value.load(); }
    operator T() const { return load(); }
};

} // namespace Daisy
