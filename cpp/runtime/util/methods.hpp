// @todo this file is a mess...

#ifndef DAISY_UTIL_METHODS_H
#define DAISY_UTIL_METHODS_H

#include <algorithm>
#include <chrono>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <memory>
#include <mutex>
#include <optional>
#include <sstream>
#include <stdexcept>
#include <string>
#include <tuple>
#include <vector>

#include "../types/Types.hpp"
#include "../types/Shared.hpp"
#include "../types/Local.hpp"
#include "../types/Optional.hpp"
#include <sstream>

namespace Daisy {

template <typename T>
struct IsString : std::integral_constant<bool, std::is_same_v<std::string, std::decay_t<T>>> {};

// The body of a class's _daisyClone: `fill` replaces the fields of a shallow copy with deep ones
template <typename T, typename F> std::shared_ptr<void> _clone(T &from, std::map<const void *, std::shared_ptr<void>> &seen, F fill)
{
    if constexpr (std::is_copy_constructible_v<T>) {
        _ObjectGuard object(from._daisyLock);
        auto copy = std::make_shared<T>(from); // no field initializer runs again
        seen[&from] = copy;                    // before the fields: they can refer back
        fill(*copy);
        return copy;
    }
    else throw std::runtime_error("this object cannot be copied");
}

namespace util {

// marks a struct or object as being printed by this thread: they can contain themselves
struct _Printing {
    static std::vector<const void *> &open()
    {
        static thread_local std::vector<const void *> values;
        return values;
    }
    bool cycle;
    explicit _Printing(const void *value) : cycle(std::find(open().begin(), open().end(), value) != open().end())
    {
        if (!cycle) open().push_back(value);
    }
    ~_Printing() { if (!cycle) open().pop_back(); }
    _Printing(const _Printing &) = delete;
};

struct _toString {
    String operator()(Integer v)       const { return std::to_string(v); }
    String operator()(Byte v)          const { return std::to_string(v); }
    String operator()(Float v)         const {
        std::ostringstream oss;
        oss << std::setprecision(std::numeric_limits<Float>::max_digits10) << v;
        return oss.str();
    }
    String operator()(const char* v)   const { return String(v); }
    String operator()(Bool v)          const { return v ? "true" : "false"; }
    String operator()(const String& v) const { return v; }

    template<typename... Ts>
    String operator()(const Union<Ts...>& v) const {
        return std::visit([this](const auto &held) { return (*this)(held); }, v.value);
    }

    // inside a list or struct a String is quoted
    template<typename... Ts>
    String quoted(const Union<Ts...>& v) const {
        return std::visit([this](const auto &held) -> String {
            if constexpr (IsString<std::decay_t<decltype(held)>>::value) return "\"" + held + "\"";
            else return (*this)(held);
        }, v.value);
    }

    template<typename T>
    String operator()(const List<T>& v) const {
        String result = "[";
        for (std::size_t i = 0; i < v.size(); ++i) {
            if (i > 0) result += ", ";
            if constexpr (IsString<T>::value)
                result += "\"" + (*this)(v[i]) + "\"";
            else if constexpr (requires { quoted(v[i]); })
                result += quoted(v[i]);
            else if constexpr (requires { (*this)(v[i]); })
                result += (*this)(v[i]);
            else
                result += "<opaque>"; // functions and the like
        }
        return result + "]";
    }

    template<typename T>
    String operator()(const std::shared_ptr<_SharedData<T>>& v) const {
        // formatted under the lock: a copy would still share nested lists
        return v->with([this](const auto &value) { return (*this)(value); });
    }

    // user structs, see Generator.Types.createStruct
    template<typename T> requires requires(const T &s) { s._daisyToString(); }
    String operator()(const T& v) const {
        // a struct can contain itself through a list, print that occurrence as {...}
        _Printing printing(&v);
        return printing.cycle ? String("{...}") : v._daisyToString();
    }

    String operator()(const Complex& v) const {
        auto r = v.real(), i = v.imag();
        return std::to_string(r) + (i >= 0 ? "+" : "") + std::to_string(i) + "i";
    }

    template<typename T>
    String operator()(const _Local<T>& v) const {
        return (*this)(v.get());
    }

    template<typename T>
    String operator()(const Optional<T>& v) const {
        if constexpr (requires { (*this)(v.get()); })
            return v.hasValue() ? (*this)(v.get()) : "None";
        else
            return v.hasValue() ? "<opaque>" : "None";
    }

    // class objects: their `toString` method, else their fields, see Generator.Types.createClass
    template<typename T> requires requires { T::_daisyName; }
    String operator()(const std::shared_ptr<T>& v) const {
        return v ? v->_daisyShow() : "None";
    }
};
inline _toString toString{};

// A struct field as printed: strings are quoted like in lists
template <typename T> String repr(const T &v)
{
    if constexpr (IsString<T>::value) return "\"" + v + "\"";
    // a shared value, read under its lock
    else if constexpr (requires { v->with([](const auto &) {}); }) return v->with([](const auto &value) { return repr(value); });
    else if constexpr (requires { toString.quoted(v); }) return toString.quoted(v);
    else if constexpr (requires { toString(v); }) return toString(v);
    else return "<opaque>";
}

// A field of an object, taken under the object's lock and printed after it is released: printing another
// object takes that object's lock. Lists and structs are copied, objects stay references
template <typename T> auto snapshot(const T &v)
{
    if constexpr (std::is_copy_constructible_v<T>) return deepCopy(v);
    else return nullptr; // prints as <opaque>
}

struct _toInteger {
    Integer operator()(const String& v) const { return static_cast<Integer>(std::stoull(v)); }
    Integer operator()(Float v)         const { return static_cast<Integer>(v); }
};
inline constexpr _toInteger toInteger{};

struct _toByte {
    Byte operator()(Integer v) const { return static_cast<Byte>(v); }
    Byte operator()(Float v)   const { return static_cast<Byte>(v); }
};
inline constexpr _toByte toByte{};

struct _toFloat {
    Float operator()(const String& v) const { return std::stod(v); }
    Float operator()(Integer v)       const { return static_cast<Float>(v); }
};
inline constexpr _toFloat toFloat{};

// Complex
inline Complex complex_new(Float r, Float i) { return Complex(r, i); }
inline Float   complex_real(Complex c)        { return c.real(); }
inline Float   complex_imag(Complex c)        { return c.imag(); }
inline Float   complex_abs(Complex c)         { return std::abs(c); }
inline Float   complex_arg(Complex c)         { return std::arg(c); }
inline Float   complex_norm(Complex c)        { return std::norm(c); }
inline Complex complex_conj(Complex c)        { return std::conj(c); }

// @todo separate into sub namespaces
// String
_Local<List<String>> strsplit(const String &s, const String &delim);
Integer strlength(const String &s);
String strslice(const String &s, Integer start, Integer end = -1);
Integer strindexof(const String &s, const String &find);
String strat(const String &s, Integer i);
Bool strincludes(const String &s, const String &find);
Bool strstartswith(const String &s, const String &find);
Bool strendswith(const String &s, const String &find);
Integer strlastindexof(const String &s, const String &find);
String strtrim(const String &s);
String strtrimstart(const String &s);
String strtrimend(const String &s);
String strtouppercase(const String &s); // ASCII only, like toLowerCase
String strtolowercase(const String &s);
String strreplace(const String &s, const String &find, const String &with);
String strreplaceall(const String &s, const String &find, const String &with);
String strrepeat(const String &s, Integer count);
// pad to `length` chars with `fill` repeated (and cut to fit); like JS padStart/padEnd
String strpadstart(const String &s, Integer length, const String &fill = " ");
String strpadend(const String &s, Integer length, const String &fill = " ");

// Integer power by squaring, exponent must not be negative (negative gives 0)
inline Integer ipow(Integer base, Integer exp)
{
    if (exp < 0) return 0;
    Integer result = 1;
    while (exp > 0) {
        if (exp & 1) result *= base;
        base *= base;
        exp >>= 1;
    }
    return result;
}

// `/` and `%`: C++ leaves integer division by zero undefined, and has no `%` for floats
template <typename A, typename B> auto divide(const A &a, const B &b)
{
    if constexpr (std::is_integral_v<A> && std::is_integral_v<B>)
        if (b == 0) throw std::runtime_error("division by zero");
    return a / b;
}

template <typename A, typename B> auto modulo(const A &a, const B &b)
{
    if constexpr (std::is_integral_v<A> && std::is_integral_v<B>) {
        if (b == 0) throw std::runtime_error("modulo by zero");
        return a % b;
    }
    else return std::fmod(a, b);
}

// List - templates must remain in the header

template <typename T> const T* listptr(const List<T> &v) // @todo inline these
{
    return v.data();
}

template <typename T> Integer listlength(const List<T> &v)
{
    return static_cast<Integer>(v.size());
}

template <typename T> String listjoin(const List<T> &v, const String &sep)
{
    std::ostringstream oss;
    for (size_t i = 0; i < v.size(); ++i) {
        if (i > 0)
            oss << sep;
        // structs, objects and optionals print as print() shows them
        if constexpr (requires { oss << v[i]; } && !requires { v[i].use_count(); })
            oss << v[i];
        else
            oss << toString(v[i]);
    }
    return oss.str();
}

// a map, filter or forEach callback may take the item's index as a second parameter
template <typename F, typename T> auto _callItem(F &fn, const T &item, Integer index)
{
    if constexpr (std::is_invocable_v<F &, const T &, Integer>)
        return fn(item, index);
    else
        return fn(item);
}

template <typename T, typename F> auto listmap(const List<T> &v, F fn)
{
    using R = decltype(_callItem(fn, v[0], 0));
    List<R> result;
    result.reserve(v.size());
    for (size_t i = 0; i < v.size(); i++)
        result.push_back(_callItem(fn, v[i], i));
    return _Local<List<R>>(std::move(result));
}

template <typename T, typename F> void listfeach(const List<T> &v, F fn)
{
    for (size_t i = 0; i < v.size(); i++)
        _callItem(fn, v[i], i);
}

template <typename T, typename F> _Local<List<T>> listfilter(const List<T> &v, F fn)
{
    List<T> result;
    for (size_t i = 0; i < v.size(); i++)
        if (_callItem(fn, v[i], i))
            result.push_back(v[i]);
    return _Local<List<T>>(std::move(result));
}

template <typename T, typename F> auto listreduce(const List<T> &v, F fn)
{
    using R = decltype(fn(v[0], v[1]));
    R accum = R{};
    for (const auto &item : v)
        accum = fn(accum, item);
    return accum;
}

// Both sort a copy, so a comparator that throws cannot leave the list half sorted
template <typename T> void listsort(List<T> &v)
{
    List<T> sorted = v;
    std::stable_sort(sorted.begin(), sorted.end());
    v = std::move(sorted);
}

// JS style comparator: negative puts a before b
template <typename T, typename F> void listsort(List<T> &v, F fn)
{
    List<T> sorted = v;
    std::stable_sort(sorted.begin(), sorted.end(), [&](const auto &a, const auto &b) { return fn(a, b) < 0; });
    v = std::move(sorted);
}

template <typename T> void listpush(List<T> &v, std::type_identity_t<T> item)
{
    v.push_back(std::move(item));
}

template <typename T> T listpop(List<T> &v)
{
    if (v.empty()) throw std::runtime_error("pop from empty list");
    T val = v.back();
    v.pop_back();
    return val;
}

template <typename T> void listpushFront(List<T> &v, const std::type_identity_t<T> &item)
{
    v.insert(v.begin(), item);
}

template <typename T> T listpopFront(List<T> &v)
{
    if (v.empty()) throw std::runtime_error("pop from empty list");
    T val = v.front();
    v.erase(v.begin());
    return val;
}

// empty instead of throwing, so the check and the take are one step on a shared list
template <typename T> Optional<T> listtryPop(List<T> &v)
{
    if (v.empty()) return {};
    return listpop(v);
}

template <typename T> Optional<T> listtryPopFront(List<T> &v)
{
    if (v.empty()) return {};
    return listpopFront(v);
}

template <typename T> void listdelete(List<T> &v, Integer index)
{
    v.erase(v.begin() + static_cast<std::ptrdiff_t>(index));
}

template <typename T> void listresize(List<T> &v, Integer size)
{
    v.resize(static_cast<size_t>(size));
}

template <typename T> Integer listindexof(const List<T> &v, const std::type_identity_t<T> &item)
{
    for (size_t i = 0; i < v.size(); i++)
        if (v[i] == item) return static_cast<Integer>(i);
    return -1;
}

template <typename T> Integer listlastindexof(const List<T> &v, const std::type_identity_t<T> &item)
{
    for (size_t i = v.size(); i-- > 0;)
        if (v[i] == item) return static_cast<Integer>(i);
    return -1;
}

template <typename T> Bool listincludes(const List<T> &v, const std::type_identity_t<T> &item)
{
    return listindexof(v, item) >= 0;
}

template <typename T, typename F> Integer listfindindex(const List<T> &v, F fn)
{
    for (size_t i = 0; i < v.size(); i++)
        if (_callItem(fn, v[i], i)) return static_cast<Integer>(i);
    return -1;
}

template <typename T, typename F> Optional<T> listfind(const List<T> &v, F fn)
{
    Integer i = listfindindex(v, fn);
    if (i < 0) return {};
    return T(v[i]);
}

template <typename T, typename F> Bool listsome(const List<T> &v, F fn)
{
    return listfindindex(v, fn) >= 0;
}

template <typename T, typename F> Bool listevery(const List<T> &v, F fn)
{
    for (size_t i = 0; i < v.size(); i++)
        if (!_callItem(fn, v[i], i)) return false;
    return true;
}

// a position in a list of `size`, where a negative one counts from the end
inline Integer _position(Integer i, size_t size) { return i < 0 ? i + static_cast<Integer>(size) : i; }

template <typename T> T listat(const List<T> &v, Integer index)
{
    Integer i = _position(index, v.size());
    if (i < 0 || i >= static_cast<Integer>(v.size())) throw std::runtime_error("list index out of range");
    return v[i];
}

template <typename T> _Local<List<T>> listslice(const List<T> &v, Integer start, std::optional<Integer> end = {})
{
    Integer size = static_cast<Integer>(v.size());
    Integer from = std::clamp<Integer>(_position(start, v.size()), 0, size);
    Integer to = std::clamp<Integer>(end ? _position(*end, v.size()) : size, from, size);
    return _Local<List<T>>(List<T>(v.begin() + from, v.begin() + to));
}

template <typename T> void listreverse(List<T> &v)
{
    std::reverse(v.begin(), v.end());
}

template <typename T> void listinsert(List<T> &v, Integer index, std::type_identity_t<T> item)
{
    Integer i = _position(index, v.size());
    if (i < 0 || i > static_cast<Integer>(v.size())) throw std::runtime_error("insert position out of range");
    v.insert(v.begin() + i, std::move(item));
}

} // namespace util
namespace builtin {
namespace file {

extern String _exe_path;
String read(const String &path);
String resolve(const String &filename);
Bool write(const String &path, const String &content);
Bool append(const String &path, const String &content);
Bool exists(const String &path);
Bool fileDelete(const String &path);
Bool mkdir(const String &path);
Integer size(const String &path);
_Local<List<String>> list(const String &path);

} // namespace file
namespace process {
String exec(const String &path);
}

namespace web {
String fetch(const String &url);
}

namespace io {

// @todo make not inline
inline std::mutex _output_mutex;
inline std::mutex _input_mutex;

template <typename... Args> void print(const Args &...args)
{
    Daisy::Threads::checkAlive();
    // formatted before taking the output lock: formatting a shared value takes its lock
    String line;
    bool first = true;
    auto addArg = [&](const auto &arg) {
        if (!first)
            line += " ";
        first = false;
        line += Daisy::util::toString(arg);
    };
    (addArg(args), ...);
    std::lock_guard<std::mutex> lock(_output_mutex);
    std::cout << line << std::endl;
}

template <typename T> inline String prompt(T arg = T{})
{
    Daisy::Threads::checkAlive();
    std::lock_guard<std::mutex> lock(_input_mutex);
    print(arg);
    String out;
    std::cin.clear();
    std::getline(std::cin, out);
    return out;
}
} // namespace io
} // namespace builtin
} // namespace Daisy

#endif
