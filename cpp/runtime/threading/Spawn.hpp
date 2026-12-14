#pragma once

#include <chrono>
#include <deque>
#include <exception>
#include <functional>
#include <future>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <vector>

#include "Channel.hpp"
#include "../types/Local.hpp"

namespace Daisy {
namespace Threads {
// Waiters for every spawned thread - joined at program exit
inline std::vector<std::future<void>> _detached_futures;
inline std::mutex _detached_mutex;

// One entry per thread spawned by the current thread since its last `await thread.children`
// shortcut: entries of explicitly awaited threads stay until `await thread.children` or thread exit, prune on spawn if spawn counts get huge
inline thread_local std::deque<std::function<void()>> _spawned_here;

// shared_future so a handle can be awaited more than once (and done() after await)
template <typename T> inline T await(const std::shared_future<T> &f)
{
    _Released released;
    return f.get();
}

template <typename T> inline bool done(const std::shared_future<T> &f)
{
    return f.valid() && f.wait_for(std::chrono::seconds(0)) == std::future_status::ready;
}

// The new thread gets its own copy of every list and struct, also of those a lambda captured.
// Shared values and objects stay the same ones
template<typename T>
decltype(auto) prepare_arg(T&& arg) {
    if constexpr (std::is_copy_constructible_v<std::decay_t<T>>) {
        Daisy::_Copying copying;
        return std::decay_t<T>(arg);
    } else {
        return std::forward<T>(arg);
    }
}


} // namespace Threads

// Channel<T>: a queue any number of threads send to and receive from, each message goes to one receiver
template <typename T>
struct _ChannelState {
    std::mutex mtx;
    std::condition_variable cv;
    std::deque<T> items; // guarded by mtx, as is closed
    bool closed = false;
};

// Sends and closes wake every `list.next()` on channels, one that is waiting or about to
// shortcut: all of them share a condition variable, upgrade to per-channel waiters if many threads wait at once
inline std::atomic<int> _selecting{0};
inline std::mutex _sent_mtx;
inline std::condition_variable _sent_cv;

inline void _wakeSelecting()
{
    if (!_selecting.load()) return;
    { std::lock_guard<std::mutex> lock(_sent_mtx); } // one between its look and its sleep cannot miss the notify
    _sent_cv.notify_all();
}

// what receive() and next() give. It takes a message only when awaited, and keeps it
template <typename T>
struct ChannelFuture {
    struct State {
        std::shared_ptr<_ChannelState<T>> channel;
        std::optional<T> msg; // guarded by channel->mtx, for next() by _sent_mtx
        std::vector<std::shared_ptr<_ChannelState<T>>> any{}; // next(): the channels to take from, `channel` is unused
    };
    std::shared_ptr<State> state;

    // nullopt: timed out. An empty Optional: closed with nothing left. Throws if the awaiting thread is cancelled
    std::optional<Daisy::Optional<T>> get(std::optional<Daisy::Integer> timeoutMs = std::nullopt) const
    {
        Threads::checkAlive();
        if (!state) throw std::runtime_error("cannot await a future that was never given a value");
        if (!state->any.empty()) return getAny(timeoutMs);
        auto &ch = *state->channel;
        Threads::_CancelWake wake(ch.mtx, ch.cv);
        auto &killed = Threads::activeSlaveChannel.channel->killchild;
        _Released released;
        std::unique_lock<std::mutex> lock(ch.mtx);
        auto ready = [&] { return state->msg || !ch.items.empty() || ch.closed || killed->load(); };
        if (!timeoutMs) ch.cv.wait(lock, ready);
        else if (!ch.cv.wait_for(lock, std::chrono::milliseconds(*timeoutMs), ready)) return std::nullopt;
        if (killed->load()) throw _CancelledException();
        if (!state->msg) {
            if (ch.items.empty()) return Daisy::Optional<T>();
            state->msg = std::move(ch.items.front());
            ch.items.pop_front();
        }
        // a copy each time: two awaits of one future must not share a list
        return Daisy::Optional<T>(Threads::prepare_arg(*state->msg));
    }
    Daisy::Optional<T> await() const { return *get(); }

    // get() of the first channel in the list that has a message. Empty once all are closed with nothing left
    std::optional<Daisy::Optional<T>> getAny(std::optional<Daisy::Integer> timeoutMs) const
    {
        Threads::_CancelWake wake(_sent_mtx, _sent_cv);
        auto &killed = Threads::activeSlaveChannel.channel->killchild;
        _Released released;
        struct Selecting {
            Selecting() { ++_selecting; }
            ~Selecting() { --_selecting; }
        } selecting;
        std::unique_lock<std::mutex> lock(_sent_mtx);
        auto ready = [&] {
            if (state->msg || killed->load()) return true;
            bool open = false;
            for (auto &ch : state->any) {
                std::lock_guard<std::mutex> inner(ch->mtx);
                if (!ch->items.empty()) {
                    state->msg = std::move(ch->items.front());
                    ch->items.pop_front();
                    return true;
                }
                open = open || !ch->closed;
            }
            return !open;
        };
        if (!timeoutMs) _sent_cv.wait(lock, ready);
        else if (!_sent_cv.wait_for(lock, std::chrono::milliseconds(*timeoutMs), ready)) return std::nullopt;
        if (killed->load()) throw _CancelledException();
        if (!state->msg) return Daisy::Optional<T>();
        return Daisy::Optional<T>(Threads::prepare_arg(*state->msg));
    }
};

template <typename T>
struct Channel {
    std::shared_ptr<_ChannelState<T>> state = std::make_shared<_ChannelState<T>>();

    void send(const T &msg) const
    {
        Threads::checkAlive();
        T own = Threads::prepare_arg(msg); // the receiver's own copy, as for a spawn argument
        {
            std::lock_guard<std::mutex> lock(state->mtx);
            if (state->closed) throw std::runtime_error("send on a closed channel");
            state->items.push_back(std::move(own));
        }
        // all of them: one may have timed out or be cancelled
        state->cv.notify_all();
        _wakeSelecting();
    }

    ChannelFuture<T> receive() const
    {
        return {std::make_shared<typename ChannelFuture<T>::State>(typename ChannelFuture<T>::State{state, std::nullopt})};
    }

    void close() const
    {
        {
            std::lock_guard<std::mutex> lock(state->mtx);
            state->closed = true;
        }
        state->cv.notify_all();
        _wakeSelecting();
    }
};

namespace Threads {

// T? of a thread's result, a result that is already optional stays as it is
template <typename T> struct _Maybe { using type = Daisy::Optional<T>; };
template <typename T> struct _Maybe<Daisy::Optional<T>> { using type = Daisy::Optional<T>; };

// Copies refer to the same thread (shared lists and `await list` copy handlers)
template <typename T> struct Handler {
    std::shared_future<T> handle;
    MasterChannel channel;

    Handler() = default;
    // Registered at spawn, not on destruction: a global handler is destroyed after join_all() has run
    // shortcut: every spawn keeps a small waiter in the registry until exit, upgrade to pruning finished ones if spawn counts get huge
    Handler(std::future<T> f, MasterChannel ch)
        : handle(f.share()), channel(std::move(ch))
    {
        _spawned_here.push_back([h = handle, ch = channel.channel]() {
            // a thread cancelled by timeout() has no result to wait for
            if (ch->killchild->load() || ch->awaited.exchange(true)) return;
            (void)h.get(); // only the wait and a possible error matter
        });
        std::lock_guard<std::mutex> lock(_detached_mutex);
        _detached_futures.push_back(std::async(std::launch::deferred, [h = handle]() { h.wait(); }));
    }

    inline ReceiveFuture receive() const { return channel.receive(); }

    inline bool canReceive() const { return channel.canReceive(); }

    inline Daisy::Integer pending() const { return channel.pending(); }

    inline void send(Daisy::String data = "") const { channel.send(data); }

    inline T await() const
    {
        throwIfCancelled(); // a cancelled thread must unwind as _CancelledException, not a catchable error
        // the child's cancellation is an ordinary error for whoever awaits it
        const char *cancelled = "cannot await a thread that was cancelled by timeout";
        if (channel.channel->killchild->load()) throw std::runtime_error(cancelled);
        channel.channel->awaited = true;
        try {
            if constexpr (std::is_void_v<T>) return Daisy::Threads::await(this->handle);
            // every await gets its own copy, awaiting threads must not share the result's lists
            else return prepare_arg(Daisy::Threads::await(this->handle));
        }
        catch (const _CancelledException &) {
            throwIfCancelled();
            throw std::runtime_error(cancelled);
        }
    }

    using Result = typename _Maybe<T>::type; // T?, never T??
    using Callback = std::conditional_t<std::is_void_v<T>, std::function<void(Daisy::Integer, Daisy::Optional<Daisy::String>)>,
                                        std::function<void(Daisy::Integer, Result, Daisy::Optional<Daisy::String>)>>;

    // runs on the thread when it ends, or here and now if it already has. Captures are copied as for spawn.
    // status: 0 returned (result), 1 error, 2 cancelled by a timeout (error)
    void onFinish(const Callback &fn) const
    {
        if (!handle.valid()) throw std::runtime_error("onFinish() on a handler with no thread");
        _Channel::Then then = [own = prepare_arg(fn)](Daisy::Integer status, const void *result, const Daisy::String *error) {
            Daisy::Optional<Daisy::String> message = error ? Daisy::Optional<Daisy::String>(*error) : Daisy::Optional<Daisy::String>();
            if constexpr (std::is_void_v<T>) own(status, message);
            else own(status, result ? Result(prepare_arg(*static_cast<const T *>(result))) : Result(), message);
        };
        {
            std::lock_guard<std::mutex> lock(channel.channel->mtx_then);
            if (!channel.channel->returned) {
                channel.channel->then.push_back(std::move(then));
                return;
            }
        }
        Daisy::Integer status = 0;
        const void *result = nullptr;
        Daisy::String error;
        try {
            if constexpr (std::is_void_v<T>) handle.get();
            else result = &handle.get();
        }
        catch (const _CancelledException &) { status = 2; }
        catch (const std::exception &e) { status = 1; error = e.what(); }
        if (channel.channel->killchild->load()) status = 2, result = nullptr;
        if (status == 2) error = "cancelled by timeout";
        then(status, result, status ? &error : nullptr);
    }

    inline bool done() const
    {
        if (!handle.valid()) throw std::runtime_error("done() on a handler with no thread");
        return Daisy::Threads::done(this->handle);
    }

    // print(handle) shows the state, it does not wait
    Daisy::String _daisyToString() const { return Daisy::Threads::done(this->handle) ? "Handler(done)" : "Handler(running)"; }
};

// `await thread.children`: awaits, in spawn order, every thread this thread spawned that has not been awaited.
// Results are discarded. A child's error is rethrown here; the threads after it stay listed for the next call
inline void awaitChildren()
{
    _Released released;
    while (!_spawned_here.empty()) {
        throwIfCancelled();
        auto next = std::move(_spawned_here.front());
        _spawned_here.pop_front();
        next();
    }
    throwIfCancelled();
}

// `await list` of handlers or receive futures: in list order, the first error is rethrown. Takes a copy, so a shared list is not locked while waiting
template <typename H> auto awaitAll(Daisy::List<H> handlers)
{
    using T = decltype(handlers.front().await());
    if constexpr (std::is_void_v<T>) {
        for (auto &h : handlers) h.await();
    }
    else {
        Daisy::List<T> results;
        results.reserve(handlers.size());
        for (auto &h : handlers) results.push_back(h.await());
        return Daisy::_Local<Daisy::List<T>>(std::move(results));
    }
}

// `list.parallelMap(fn)`: spawnOne starts fn(item) for one item. Results in list order
template <typename T, typename F> auto parallelMap(const Daisy::List<T> &items, F spawnOne)
{
    Daisy::List<decltype(spawnOne(items.front()))> handlers;
    handlers.reserve(items.size());
    for (const auto &item : items) handlers.push_back(spawnOne(item));
    return awaitAll(std::move(handlers));
}

// `list.next()`: waits until any thread in the list has ended, removes its handle and returns it.
// Of several ended ones, the first in list order
template <typename T> ChannelFuture<T> nextOf(const Daisy::List<Daisy::Channel<T>> &channels)
{
    throwIfCancelled();
    if (channels.empty()) throw std::runtime_error("next() on an empty list");
    typename ChannelFuture<T>::State from{};
    for (const auto &c : channels) from.any.push_back(c.state);
    return {std::make_shared<typename ChannelFuture<T>::State>(std::move(from))};
}

template <typename T> Handler<T> nextOf(Daisy::List<Handler<T>> &handlers)
{
    throwIfCancelled();
    if (handlers.empty()) throw std::runtime_error("next() on an empty list");
    for (const auto &h : handlers) {
        if (!h.handle.valid()) throw std::runtime_error("next() on a list holding a handle that was never spawned");
    }
    std::size_t found = 0;
    {
        _CancelWake wake(_finished_mtx, _finished_cv);
        auto &killed = activeSlaveChannel.channel->killchild;
        _Released released;
        std::unique_lock<std::mutex> lock(_finished_mtx);
        _finished_cv.wait(lock, [&] {
            for (found = 0; found < handlers.size(); ++found) {
                if (handlers[found].channel.channel->finished) return true;
            }
            return killed->load();
        });
        if (killed->load()) throw _CancelledException();
    }
    Handler<T> next = std::move(handlers[found]);
    handlers.erase(handlers.begin() + static_cast<std::ptrdiff_t>(found));
    next.handle.wait(); // `finished` is set just before the result is ready
    return next;
}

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

// run on new thread. Unheld: the handle is thrown away, so nothing else would report an error, see spawnUnheld
template <bool Unheld, typename FuncT, typename... ArgsT>
auto _spawn(const char *where, FuncT &&function, ArgsT &&...args)
{
    checkAlive();
    auto [master, slave] = Daisy::Threads::make_channel();
    using ReturnType = std::decay_t<
        std::invoke_result_t<std::decay_t<FuncT>, Daisy::Threads::SlaveChannel,
                             std::decay_t<decltype(prepare_arg(std::forward<ArgsT>(args)))>...>>;
    auto parent = activeSlaveChannel.channel;
    parent->addChild(master.channel);
    auto run = [parent, where](auto fn, SlaveChannel channel, auto... a) -> ReturnType {
        activeSlaveChannel = channel; // lambdas and builtins do not set it themselves
        struct Running {
            std::shared_ptr<_Channel> parent, self;
            ~Running()
            {
                --parent->childrenRunning;
                _markEnded(*self);
                {
                    std::lock_guard<std::mutex> lock(_finished_mtx);
                    self->finished = true;
                }
                _finished_cv.notify_all();
            }
        } running{parent, channel.channel};
        auto self = channel.channel;
        // a failed thread still runs its callbacks, also when the failure is its own cancellation
        auto failed = [&self](Daisy::Integer status, const Daisy::String &error) {
            _cooperative = true; // the callbacks must not be unwound by the cancellation they report
            self->runThen(status, nullptr, &error);
        };
        auto finished = [&](const void *result) {
            if (self->killchild->load()) failed(2, "cancelled by timeout");
            else self->runThen(0, result);
        };
        auto run_fn = [&] {
            try {
                return std::invoke(std::move(fn), std::move(channel), std::move(a)...);
            }
            catch (const _CancelledException &) { failed(2, "cancelled by timeout"); throw; }
            catch (const std::exception &e) {
                // one insertion, so warnings of two threads do not mix
                if constexpr (Unheld)
                    if (!self->killchild->load()) std::cerr << std::string("warning: error in the thread spawned at ") + where + ": " + e.what() + "\n";
                failed(1, e.what());
                throw;
            }
        };
        if constexpr (std::is_void_v<ReturnType>) {
            run_fn();
            finished(nullptr);
        }
        else {
            auto result = run_fn();
            finished(&result);
            // the result may still be reachable from this thread's side, such as a global or a field
            if constexpr (std::is_copy_constructible_v<ReturnType>) return prepare_arg(result);
            else return result;
        }
    };
    _goConcurrent();
    auto future = std::async(std::launch::async, std::move(run), std::forward<FuncT>(function),
                             slave, prepare_arg(std::forward<ArgsT>(args))...);
    ++parent->childrenRunning; // only this thread reads it, so counting after the launch is safe
    return Handler<ReturnType>{std::move(future), std::move(master)};
}

template <typename FuncT, typename... ArgsT>
auto spawn(FuncT &&function, ArgsT &&...args)
{
    return _spawn<false>(nullptr, std::forward<FuncT>(function), std::forward<ArgsT>(args)...);
}

// `spawn f()` as its own statement: an error is printed as soon as it happens
template <typename FuncT, typename... ArgsT>
auto spawnUnheld(const char *where, FuncT &&function, ArgsT &&...args)
{
    return _spawn<true>(where, std::forward<FuncT>(function), std::forward<ArgsT>(args)...);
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
    export rt name(const Daisy::Threads::SlaveChannel &__DAISY_channel __VA_OPT__(, ) \
                       __VA_ARGS__)                                            \
    {

#define CALLABLE_METHOD(rt, name, ...)                                         \
    rt name(__VA_ARGS__)                                                       \
    {                                                                          \
        Daisy::Threads::checkAlive();