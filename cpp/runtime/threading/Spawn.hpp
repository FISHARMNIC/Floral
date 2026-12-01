#pragma once

#include <chrono>
#include <exception>
#include <future>
#include <mutex>
#include <vector>

#include "Channel.hpp"
#include "../types/Local.hpp"

namespace Daisy {
namespace Threads {
// Registry of fire-and-forget futures - joined at program exit
inline std::vector<std::future<void>> _detached_futures;
inline std::mutex _detached_mutex;

// shared_future so a handle can be awaited more than once (and done() after await)
template <typename T> inline T await(std::shared_future<T> &f) { return f.get(); }

template <typename T> inline bool done(std::shared_future<T> &f)
{
    return f.valid() && f.wait_for(std::chrono::seconds(0)) == std::future_status::ready;
}

template<typename T>
struct is_local : std::false_type {};

template<typename T>
struct is_local<_Local<T>> : std::true_type {};

template<typename T>
decltype(auto) prepare_arg(T&& arg) {
    if constexpr (is_local<std::decay_t<T>>::value) {
        return arg.copyOnThread();
    } else {
        return std::forward<T>(arg);
    }
}


template <typename T> struct Handler {
    std::shared_future<T> handle;
    MasterChannel channel;

    Handler() = default;
    Handler(std::future<T> f, MasterChannel ch)
        : handle(f.share()), channel(std::move(ch))
    {
    }
    Handler(Handler &&) = default;
    Handler &operator=(Handler &&) = default;
    Handler(const Handler &) = delete;
    Handler &operator=(const Handler &) = delete;

    inline Daisy::String receive() { return channel.receive(); }

    inline bool canReceive() { return channel.canReceive(); }

    inline Daisy::Integer pending() { return channel.pending(); }

    inline void send(Daisy::String data = "") { channel.send(data); }

    inline T await()
    {
        checkAlive(); // a cancelled thread must unwind as _CancelledException, not a catchable error
        return Daisy::Threads::await(this->handle);
    }

    inline bool done() { return Daisy::Threads::done(this->handle); }

    // When a Handler is discarded as a statement, move its future into the
    // registry so the thread keeps running and is joined at exit.
    ~Handler()
    {
        if (handle.valid() && !done()) {
            std::lock_guard<std::mutex> lock(_detached_mutex);
            _detached_futures.push_back(
                std::async(std::launch::deferred, [h = handle]() {
                    try {
                        (void)h.get();
                    }
                    catch (...) {
                    }
                }));
        }
    }
};

// Join all fire-and-forget threads - call at end of main
// Threads can still register new detached threads while we wait, so keep going until none are left
inline void join_all()
{
    while (true) {
        std::future<void> next;
        {
            std::lock_guard<std::mutex> lock(_detached_mutex);
            if (_detached_futures.empty()) return;
            next = std::move(_detached_futures.back());
            _detached_futures.pop_back();
        }
        if (next.valid()) next.get();
    }
}

// run on new thread
template <typename FuncT, typename... ArgsT>
auto spawn(FuncT &&function, ArgsT &&...args)
{
    checkAlive();
    auto [master, slave] = Daisy::Threads::make_channel();
    auto future = std::async(std::launch::async, std::forward<FuncT>(function),
                             slave, prepare_arg(std::forward<ArgsT>(args))...);
    using ReturnType =
        std::invoke_result_t<std::decay_t<FuncT>, Daisy::Threads::SlaveChannel,
                             std::decay_t<decltype(prepare_arg(std::forward<ArgsT>(args)))>...>;
    return Handler<ReturnType>{std::move(future), std::move(master)};
}

// run on single thread
template <typename FuncT, typename... ArgsT>
auto call(FuncT &function, ArgsT &&...args)
{
    checkAlive();
    return function(activeSlaveChannel, std::forward<ArgsT>(args)...);
}
} // namespace Threads
} // namespace Daisy

#define DAISY_FUNCTION(rt, name, ...)                                          \
    export rt name(Daisy::Threads::SlaveChannel __DAISY_channel __VA_OPT__(, ) \
                       __VA_ARGS__)                                            \
    {                                                                          \
        Daisy::Threads::activeSlaveChannel = __DAISY_channel;

#define CALLABLE_METHOD(rt, name, ...)                                         \
    rt name(__VA_ARGS__)                                                       \
    {                                                                          \
        Daisy::Threads::checkAlive();