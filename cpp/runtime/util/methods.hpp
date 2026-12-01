// @todo this file is a mess...

#ifndef DAISY_UTIL_METHODS_H
#define DAISY_UTIL_METHODS_H

#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <vector>

#include "../types/Types.hpp"
#include "../types/Shared.hpp"
#include "../types/Local.hpp"
#include <sstream>

namespace Daisy {

template <typename T>
struct IsString : std::integral_constant<bool, std::is_same_v<std::string, std::decay_t<T>>> {};

namespace util {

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

    template<typename T>
    String operator()(const List<T>& v) const {
        String result = "[";
        for (std::size_t i = 0; i < v.size(); ++i) {
            if (i > 0) result += ", ";
            if constexpr (IsString<T>::value)
                result += "\"" + (*this)(v[i]) + "\"";
            else
                result += (*this)(v[i]);
        }
        return result + "]";
    }

    template<typename T>
    String operator()(const std::shared_ptr<_SharedData<T>>& v) const {
        return (*this)(v->get());
    }

    String operator()(const Complex& v) const {
        auto r = v.real(), i = v.imag();
        return std::to_string(r) + (i >= 0 ? "+" : "") + std::to_string(i) + "i";
    }

    template<typename T>
    String operator()(const _Local<T>& v) const {
        return (*this)(const_cast<_Local<T>&>(v).get());
    }
};
inline _toString toString{};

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
        oss << v[i];
    }
    return oss.str();
}

template <typename T, typename F> auto listmap(const List<T> &v, F fn)
{
    using R = decltype(fn(v[0]));
    List<R> result;
    result.reserve(v.size());
    for (const auto &item : v)
        result.push_back(fn(item));
    return _Local<List<R>>(std::move(result));
}

template <typename T, typename F> void listfeach(const List<T> &v, F fn)
{
    for (const auto &item : v)
        fn(item);
}

template <typename T, typename F> _Local<List<T>> listfilter(const List<T> &v, F fn)
{
    List<T> result;
    for (const auto &item : v)
        if (fn(item))
            result.push_back(item);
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

template <typename T> void listpush(List<T> &v, T item)
{
    v.push_back(std::move(item));
}

template <typename T> T listpop(List<T> &v)
{
    T val = v.back();
    v.pop_back();
    return val;
}

template <typename T> void listpushFront(List<T> &v, const T &item)
{
    v.insert(v.begin(), item);
}

template <typename T> T listpopFront(List<T> &v)
{
    T val = v.front();
    v.erase(v.begin());
    return val;
}

template <typename T> void listdelete(List<T> &v, Integer index)
{
    v.erase(v.begin() + static_cast<std::ptrdiff_t>(index));
}

template <typename T> void listresize(List<T> &v, Integer size)
{
    v.resize(static_cast<size_t>(size));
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
Bool remove(const String &path);
Bool mkdir(const String &path);
Integer size(const String &path);
List<String> list(const String &path);

} // namespace file
namespace process {
String exec(const String &path);
}

namespace web {
String fetch(const String &url);
}

namespace io {

template <typename T> void _printOne(const T &arg)
{
    std::cout << Daisy::util::toString(arg);
}

// @todo make not inline
inline std::mutex _output_mutex;
inline std::mutex _input_mutex;

template <typename... Args> void print(const Args &...args)
{
    Daisy::Threads::checkAlive();
    std::lock_guard<std::mutex> lock(_output_mutex);
    bool first = true;
    auto printArg = [&](const auto &arg) {
        if (!first)
            std::cout << " ";
        first = false;
        _printOne(arg);
    };
    (printArg(args), ...);
    std::cout << std::endl;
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
