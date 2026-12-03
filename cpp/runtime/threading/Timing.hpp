#pragma once

#include <chrono>
#include <cstdint>
#include <thread>

#include "Spawn.hpp"

namespace Daisy {
namespace Timing {

inline void sleep_ms(uint64_t milliseconds)
{
    std::this_thread::sleep_for(std::chrono::milliseconds(milliseconds));
}

template <typename T> struct TimeoutResponse {
    T res = T{};
    bool fail = true;
};

// a thread with no return value has no `res`
template <> struct TimeoutResponse<void> {
    bool fail = true;
};

template <typename T>
inline TimeoutResponse<T> timeout(Threads::Handler<T>&& child, Daisy::Integer time_ms)
{
    TimeoutResponse<T> res;
    auto &killed = child.channel.channel->killchild;
    if (killed->load()) return res; // already timed out

    auto status = child.handle.wait_for(std::chrono::milliseconds(time_ms));
    if (status == std::future_status::timeout) {
        child.channel.channel->cancel();
        res.fail = true;
    }
    else {
        res.fail = false;
        child.channel.channel->awaited = true;
        if constexpr (std::is_void_v<T>) Daisy::Threads::await(child.handle);
        else res.res = Daisy::Threads::await(child.handle);
    }

    return res;
}

template <typename T>
inline TimeoutResponse<T> timeout(Threads::Handler<T>& child, Daisy::Integer time_ms)
{
    return timeout(std::move(child), time_ms);
}
} // namespace Timing
} // namespace Daisy
