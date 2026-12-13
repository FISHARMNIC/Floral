#pragma once

#include <chrono>
#include <condition_variable>
#include <mutex>
#include <cstdint>
#include <thread>

#include "Spawn.hpp"
#include "../types/Shared.hpp"

namespace Daisy {
namespace Timing {

// milliseconds on a clock that only goes forward, for lib/timer
inline Daisy::Integer now_ms()
{
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// A cancel wakes it: it then throws like other waits, or just returns once the thread reads thread.cancelled
inline void sleep_ms(uint64_t milliseconds)
{
    Threads::checkAlive();
    std::mutex mtx;
    std::condition_variable cv;
    Threads::_CancelWake wake(mtx, cv);
    auto &killed = Threads::activeSlaveChannel.channel->killchild;
    _Released released;
    std::unique_lock<std::mutex> lock(mtx);
    cv.wait_for(lock, std::chrono::milliseconds(milliseconds), [&] { return killed->load(); });
    Threads::checkAlive();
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
inline TimeoutResponse<T> timeout(const Threads::Handler<T> &child, Daisy::Integer time_ms)
{
    TimeoutResponse<T> res;
    auto &killed = child.channel.channel->killchild;
    if (killed->load()) return res; // already timed out

    _Released released;
    auto status = child.handle.wait_for(std::chrono::milliseconds(time_ms));
    if (status == std::future_status::timeout) {
        child.channel.channel->cancel();
        res.fail = true;
    }
    else {
        res.fail = false;
        child.channel.channel->awaited = true;
        if constexpr (std::is_void_v<T>) Daisy::Threads::await(child.handle);
        else res.res = Threads::prepare_arg(Daisy::Threads::await(child.handle));
    }

    return res;
}

// Cancels the thread as soon as condition() is true, returns when it ends by itself before that. The condition is
// checked like waitUntil's, after each write to a shared variable
template <typename T, typename F>
inline TimeoutResponse<T> cancelWhen(const Threads::Handler<T> &child, F condition)
{
    if (!child.handle.valid()) throw std::runtime_error("cancelWhen() on a handler with no thread");
    auto channel = child.channel.channel;
    TimeoutResponse<T> res;
    if (channel->killchild->load()) return res; // already cancelled
    auto ended = [&] {
        std::lock_guard<std::mutex> lock(channel->mtx_then);
        return channel->returned;
    };
    {
        std::lock_guard<std::mutex> lock(channel->mtx_then);
        // the thread's end counts as a write, so the wait below sees it
        if (!channel->returned) channel->then.push_back([](Daisy::Integer, const void *, const Daisy::String *) { _WriteNotice notice; });
    }
    Threads::waitUntil([&] { return ended() || condition(); });
    if (!ended()) {
        channel->cancel();
        return res;
    }
    {
        _Released released;
        child.handle.wait();
    }
    if (channel->killchild->load()) return res;
    return timeout(child, 0);
}

template <typename T>
TimeoutResponse<Daisy::Optional<T>> timeout(const ChannelFuture<T> &future, Daisy::Integer time_ms)
{
    TimeoutResponse<Daisy::Optional<T>> res;
    if (auto msg = future.get(time_ms)) {
        res.res = std::move(*msg);
        res.fail = false;
    }
    return res;
}

// a future that times out stays usable and no message is lost
inline TimeoutResponse<Daisy::Optional<Daisy::String>> timeout(const Threads::ReceiveFuture &future, Daisy::Integer time_ms)
{
    TimeoutResponse<Daisy::Optional<Daisy::String>> res;
    if (auto msg = future.get(time_ms)) {
        res.res = std::move(*msg);
        res.fail = false;
    }
    return res;
}
} // namespace Timing
} // namespace Daisy
