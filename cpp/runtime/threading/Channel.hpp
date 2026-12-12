#ifndef THREADS_CHANNEL_H
#define THREADS_CHANNEL_H

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <memory>
#include <mutex>
#include <optional>
#include <queue>
#include <stdexcept>
#include <vector>
#include <algorithm>

#include "../types/Types.hpp"

#define __DT_NOSPAWN "__DT_NO_SPAWN"

namespace Daisy {
namespace Threads {

// Notified whenever a spawned thread ends, for `list.next()`
// shortcut: every end wakes every next(), upgrade to per-list waiters if many threads wait at once
inline std::mutex _finished_mtx;
inline std::condition_variable _finished_cv;

struct _Channel {
    std::queue<Daisy::String> s2m; // spawn -> main
    std::queue<Daisy::String> m2s; // main -> spawn

    std::mutex mtx_s2m;
    std::mutex mtx_m2s;

    std::condition_variable cv_s2m;
    std::condition_variable cv_m2s;

    // @todo does this need to be share since _Channel is only used as a sharedptr
    std::shared_ptr<std::atomic<bool>> killchild;

    std::atomic<bool> awaited{false}; // the thread's result has been collected, see awaitChildren()

    Daisy::Integer id = 0; // thread.id, set before the thread starts. 0 is the main thread
    std::atomic<Daisy::Integer> childrenRunning{0};
    bool finished = false; // the thread has ended. Guarded by _finished_mtx
    std::atomic<bool> ended{false}; // same, readable by a parent waiting in receive(), see _markEnded

    // where the thread is blocked. Guarded by mtx_wake, see _CancelWake
    std::mutex mtx_wake;
    std::mutex *wake_mtx = nullptr;
    std::condition_variable *wake_cv = nullptr;

    // the threads this one spawned: cancelling it cancels them too, or one waiting on its parent would hang the exit
    std::mutex mtx_kids;
    std::vector<std::weak_ptr<_Channel>> kids;

    _Channel() : killchild(std::make_shared<std::atomic<bool>>(false)) {}

    // Sets the kill flag and wakes the thread out of a blocking wait.
    // The waiter's mutex is taken before notifying, so a thread about to sleep cannot miss it
    void addChild(const std::shared_ptr<_Channel> &kid)
    {
        {
            std::lock_guard<std::mutex> lock(mtx_kids);
            std::erase_if(kids, [](auto &k) { return k.expired(); });
            kids.push_back(kid);
        }
        if (killchild->load()) kid->cancel(); // spawned by a thread that was just cancelled
    }

    void cancel()
    {
        killchild->store(true);
        std::vector<std::weak_ptr<_Channel>> copy;
        {
            std::lock_guard<std::mutex> lock(mtx_kids);
            copy = kids;
        }
        for (auto &k : copy)
            if (auto kid = k.lock()) kid->cancel();
        std::lock_guard<std::mutex> lock(mtx_wake);
        if (wake_cv) {
            std::lock_guard<std::mutex> waiter(*wake_mtx);
            wake_cv->notify_all();
        }
    }

};

// What receive() gives. It takes the next message only when it is successfully awaited and then keeps it,
// so awaiting it again gives the same string. Copies are the same future
struct ReceiveFuture {
    struct State {
        std::shared_ptr<_Channel> channel; // null: msg is already known
        bool fromChild = false;            // which queue to take from
        std::optional<Daisy::String> msg;  // guarded by that queue's mutex
    };
    std::shared_ptr<State> state;

    // empty if no message arrived within timeoutMs. Throws if the awaiting thread is cancelled
    std::optional<Daisy::String> get(std::optional<Daisy::Integer> timeoutMs = std::nullopt) const;
    Daisy::String await() const { return *get(); }
};

inline ReceiveFuture _receiveFrom(std::shared_ptr<_Channel> channel, bool fromChild)
{
    return {std::make_shared<ReceiveFuture::State>(ReceiveFuture::State{std::move(channel), fromChild, std::nullopt})};
}

// Comms to child
struct MasterChannel {
    std::shared_ptr<_Channel> channel;
    // public:

    MasterChannel(std::shared_ptr<_Channel> ch = 0) : channel(ch) {}

    void send(const Daisy::String &msg) const
    {
        {
            std::lock_guard<std::mutex> lock(channel->mtx_m2s);
            channel->m2s.push(msg);
        }
        channel->cv_m2s.notify_all();
    }

    ReceiveFuture receive() const { return _receiveFrom(channel, true); }

    Daisy::Integer pending() const
    {
        std::unique_lock<std::mutex> lock(channel->mtx_s2m);
        return channel->s2m.size();
    }

    Daisy::Bool canReceive() const { return pending() != 0; }
};

// Comms to parent
struct SlaveChannel {
    std::shared_ptr<_Channel> channel;
    bool isSpawned = false;
    // public:
    SlaveChannel(std::shared_ptr<_Channel> ch, bool spawned = false) : channel(ch), isSpawned(spawned) {}

    void send(const Daisy::String &msg = "") const
    {
        if (!isSpawned) return;
        std::lock_guard<std::mutex> lock(channel->mtx_s2m);
        channel->s2m.push(msg);
        channel->cv_s2m.notify_all();
    }

    ReceiveFuture receive() const
    {
        if (!isSpawned) return {std::make_shared<ReceiveFuture::State>(ReceiveFuture::State{nullptr, false, __DT_NOSPAWN})};
        return _receiveFrom(channel, false);
    }

    Daisy::Integer pending() const
    {
        if (!isSpawned) return 0;
        std::unique_lock<std::mutex> lock(channel->mtx_m2s);
        return channel->m2s.size();
    }

    Daisy::Bool canReceive() const { return pending() != 0; }
};

extern thread_local SlaveChannel activeSlaveChannel;

inline void throwIfCancelled()
{
    if (activeSlaveChannel.channel->killchild->load()) {
        throw _CancelledException();
    }
}

// set once the thread reads thread.cancelled: it then stops itself, and only waiting unwinds it
inline thread_local bool _cooperative = false;

inline void checkAlive()
{
    if (!_cooperative) throwIfCancelled();
}

inline Daisy::Bool threadCancelled()
{
    _cooperative = true; // even when false, or a cancel right after the read would still unwind
    return activeSlaveChannel.channel->killchild->load();
}

inline Daisy::Integer threadId() { return activeSlaveChannel.channel->id; }

inline Daisy::Integer childrenPending() { return activeSlaveChannel.channel->childrenRunning.load(); }

// Lets cancel() wake the current thread while it waits on cv.
// Must be declared before mtx is locked (and so destroyed after it is unlocked): cancel() locks mtx_wake, then mtx
struct _CancelWake {
    std::shared_ptr<_Channel> channel = activeSlaveChannel.channel;

    _CancelWake(std::mutex &mtx, std::condition_variable &cv) { set(&mtx, &cv); }
    ~_CancelWake() { set(nullptr, nullptr); }
    _CancelWake(const _CancelWake &) = delete;

    void set(std::mutex *mtx, std::condition_variable *cv)
    {
        std::lock_guard<std::mutex> lock(channel->mtx_wake);
        channel->wake_mtx = mtx;
        channel->wake_cv = cv;
    }
};

// the thread has ended: wakes a parent waiting for its messages
inline void _markEnded(_Channel &ch)
{
    ch.ended.store(true);
    { std::lock_guard<std::mutex> lock(ch.mtx_s2m); } // a waiter between its check and its sleep cannot miss the notify
    ch.cv_s2m.notify_all();
}

inline std::optional<Daisy::String> ReceiveFuture::get(std::optional<Daisy::Integer> timeoutMs) const
{
    checkAlive();
    if (!state) throw std::runtime_error("cannot await a future that was never given a value");
    if (!state->channel) return state->msg;

    auto &ch = *state->channel;
    auto &queue = state->fromChild ? ch.s2m : ch.m2s;
    auto &mtx = state->fromChild ? ch.mtx_s2m : ch.mtx_m2s;
    auto &cv = state->fromChild ? ch.cv_s2m : ch.cv_m2s;

    _CancelWake wake(mtx, cv);
    auto &killed = activeSlaveChannel.channel->killchild;
    std::unique_lock<std::mutex> lock(mtx);
    // a child that has ended and left nothing in the queue will never send again
    auto ready = [&] { return state->msg || !queue.empty() || killed->load() || (state->fromChild && ch.ended.load()); };
    if (!timeoutMs) cv.wait(lock, ready);
    else if (!cv.wait_for(lock, std::chrono::milliseconds(*timeoutMs), ready)) return std::nullopt;
    if (killed->load()) throw _CancelledException();
    if (!state->msg && queue.empty()) {
        if (timeoutMs) return std::nullopt;
        throw std::runtime_error("receive() on a thread that has finished with nothing left to send");
    }
    if (!state->msg) {
        state->msg = std::move(queue.front());
        queue.pop();
        cv.notify_all(); // others may be awaiting this same future
    }
    return state->msg;
}

inline std::pair<MasterChannel, SlaveChannel> make_channel()
{
    static std::atomic<Daisy::Integer> lastId{0};
    auto ch = std::make_shared<_Channel>();
    ch->id = ++lastId;
    return {MasterChannel(ch), SlaveChannel(ch, true)};
}
} // namespace Threads
} // namespace Daisy

#endif