#pragma once

#include <type_traits>
#include <variant>

#include "Local.hpp"

namespace Daisy {

// `A | B` in Bud: plain data only (numbers, Bool, String, structs of those), deep copied on the way in and
// never changed afterwards, so copying a Union shares nothing that could be written
template <typename... Ts> struct Union {
    std::variant<Ts...> value;

    Union() = default;
    template <typename T> requires (std::is_same_v<T, Ts> || ...) Union(const T &v) : value(v) {}

    // `x is T`, and x read as a T inside that branch
    template <typename T> bool is() const { return std::holds_alternative<T>(value); }
    template <typename T> const T &as() const { return std::get<T>(value); }

    // for a struct with a union field, which is compared field by field
    friend bool operator==(const Union &a, const Union &b) { return a.value == b.value; }
};

} // namespace Daisy
