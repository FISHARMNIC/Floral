#pragma once
#include <complex>
#include <condition_variable>
#include <cstdint>
#include <stdint.h>
#include <string>
#include <vector>
#include <semaphore>
#include <mutex>
#include <condition_variable>
// #include "../threading/Channel.hpp"

#define DAISY_TCANCEL "__DTHREAD_CANCELLED__"

namespace Daisy {

    namespace Threads {
        
    };

    struct _CancelledException : public std::exception {
    const char* what() const noexcept override {
        return DAISY_TCANCEL;
    }
};

using Integer = int64_t;
using Byte = uint8_t;
using String = std::string;
using Float = double;
using Bool = bool;
using Complex = std::complex<double>;
template <typename T> using List = std::vector<T>;

// list[i]: an index outside the list is a catchable error, not a read of other memory
[[noreturn]] __attribute__((noinline, cold)) inline void indexOutOfRange(long long i, size_t n)
{
    throw std::runtime_error("index " + std::to_string(i) + " is out of range for a list of " + std::to_string(n));
}

template <typename V> inline decltype(auto) at(V &&v, long long i)
{
    if (__builtin_expect(static_cast<unsigned long long>(i) >= v.size(), 0)) indexOutOfRange(i, v.size());
    return (std::forward<V>(v)[i]);
}


} // namespace Daisy
