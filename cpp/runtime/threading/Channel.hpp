#ifndef THREADS_CHANNEL_H
#define THREADS_CHANNEL_H

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <memory>
#include <mutex>
#include <queue>

#include "../types/Types.hpp"

#define __DT_NOSPAWN "__DT_NO_SPAWN"
#define __DT_TIMEOUT "__DT_TIMEOUT" // receive(ms) returned no message in time

namespace Daisy {
namespace Threads {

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

    // where the thread is blocked, if not in receive(). Guarded by mtx_wake, see _CancelWake
    std::mutex mtx_wake;
    std::mutex *wake_mtx = nullptr;
    std::condition_variable *wake_cv = nullptr;

    _Channel() : killchild(std::make_shared<std::atomic<bool>>(false)) {}

    // Sets the kill flag and wakes the thread out of a blocking wait.
    // Each waiter's mutex is taken before notifying, so a thread about to sleep cannot miss it
    void cancel()
    {
        killchild->store(true);
        {
            std::lock_guard<std::mutex> lock(mtx_m2s);
            cv_m2s.notify_all();
        }
        std::lock_guard<std::mutex> lock(mtx_wake);
        if (wake_cv) {
            std::lock_guard<std::mutex> waiter(*wake_mtx);
            wake_cv->notify_all();
        }
    }

};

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
        channel->cv_m2s.notify_one();
    }

    Daisy::String receive() const
    {
        std::unique_lock<std::mutex> lock(channel->mtx_s2m);
        channel->cv_s2m.wait(lock, [this] { return !channel->s2m.empty(); });
        Daisy::String msg = channel->s2m.front();
        channel->s2m.pop();
        return msg;
    }

    Daisy::String receive(Daisy::Integer timeoutMs) const
    {
        std::unique_lock<std::mutex> lock(channel->mtx_s2m);
        if (!channel->cv_s2m.wait_for(lock, std::chrono::milliseconds(timeoutMs), [this] { return !channel->s2m.empty(); }))
            return __DT_TIMEOUT;
        Daisy::String msg = channel->s2m.front();
        channel->s2m.pop();
        return msg;
    }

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
        channel->cv_s2m.notify_one();
    }

    Daisy::String receive() const
    { // @todo def shouldnt be in here
        if (!isSpawned) return __DT_NOSPAWN;
        std::unique_lock<std::mutex> lock(channel->mtx_m2s);
        channel->cv_m2s.wait(lock, [this] { return !channel->m2s.empty() || channel->killchild->load(); });
        if (channel->m2s.empty()) throw _CancelledException();
        Daisy::String msg = channel->m2s.front();
        channel->m2s.pop();
        return msg;
    }

    Daisy::String receive(Daisy::Integer timeoutMs) const
    {
        if (!isSpawned) return __DT_NOSPAWN;
        std::unique_lock<std::mutex> lock(channel->mtx_m2s);
        auto ready = [this] { return !channel->m2s.empty() || channel->killchild->load(); };
        if (!channel->cv_m2s.wait_for(lock, std::chrono::milliseconds(timeoutMs), ready)) return __DT_TIMEOUT;
        if (channel->m2s.empty()) throw _CancelledException();
        Daisy::String msg = channel->m2s.front();
        channel->m2s.pop();
        return msg;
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

inline void checkAlive()
{
    if (activeSlaveChannel.channel->killchild->load()) {
        throw _CancelledException();
    }
};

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

inline std::pair<MasterChannel, SlaveChannel> make_channel()
{
    auto ch = std::make_shared<_Channel>();
    return {MasterChannel(ch), SlaveChannel(ch, true)};
}
} // namespace Threads
} // namespace Daisy

#endif