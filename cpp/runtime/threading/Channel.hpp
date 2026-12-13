#ifndef THREADS_CHANNEL_H
#define THREADS_CHANNEL_H

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <memory>
#include <mutex>
#include <functional>
#include <optional>
#include <queue>
#include <stdexcept>
#include <vector>
#include <atomic>
#include <algorithm>

#include "../types/Optional.hpp"
#include "../types/Types.hpp"


namespace Daisy {
namespace Threads {

// Notified whenever a spawned thread ends, for `list.next()`
// shortcut: every end wakes every next(), upgrade to per-list waiters if many threads wait at once
inline std::mutex _finished_mtx;
inline std::condition_variable _finished_cv;

} // namespace Threads

// --- shared class objects: a method call holds the object's lock ---

// false until a second thread can exist. Locks that only keep threads apart are skipped until then, see _goConcurrent
inline std::atomic<bool> _concurrent{false};
struct _ObjectLock {
    std::atomic<bool> shared{false}; // set by `shared x = ...`, unshared objects never touch the mutex
    std::recursive_mutex mtx;
    _ObjectLock() = default;
    _ObjectLock(const _ObjectLock &from) : shared(from.shared.load()) {} // a copied object, with a lock of its own
};
// this thread's held object locks, one entry per guard
inline thread_local std::vector<std::recursive_mutex *> _objectLocks;
// the object of the method a thread was spawned to run: that call takes no lock
inline thread_local const _ObjectLock *_spawnedMethod = nullptr;

// checkAlive() for code above its definition
inline void _checkAfterWait();

struct _ObjectGuard;
// every method running on this thread, newest first
inline thread_local _ObjectGuard *_objectFrames = nullptr;

// shortcut: waiting for an object's lock is not woken by a cancel (it is checked once the lock is got), and two
// objects locking each other deadlock
struct _ObjectGuard {
    _ObjectLock &lock;
    _ObjectGuard *outer = _objectFrames;
    std::recursive_mutex *held = nullptr;
    explicit _ObjectGuard(_ObjectLock &l) : lock(l)
    {
        _objectFrames = this;
        if (_spawnedMethod == &lock) {
            _spawnedMethod = nullptr;
            return;
        }
        if (lock.shared.load(std::memory_order_relaxed) && _concurrent.load(std::memory_order_relaxed)) take();
    }
    void take()
    {
        // had to wait: a thread cancelled meanwhile must not run the method. Free lock, no extra cost
        if (!lock.mtx.try_lock()) {
            lock.mtx.lock();
            try { _checkAfterWait(); }
            catch (...) {
                lock.mtx.unlock();
                _objectFrames = outer; // thrown from the constructor, the destructor will not run
                throw;
            }
        }
        held = &lock.mtx;
        _objectLocks.push_back(held);
    }
    ~_ObjectGuard()
    {
        _objectFrames = outer;
        if (!held) return;
        // not always the last one: _share() takes locks for older frames
        _objectLocks.erase(std::next(std::find(_objectLocks.rbegin(), _objectLocks.rend(), held)).base());
        held->unlock();
    }
    _ObjectGuard(const _ObjectGuard &) = delete;
};

// Marks an object shared. Methods already running on it (it was this thread's alone until now) took no
// lock, so they take it here, before another thread can get the object
inline void _share(_ObjectLock &lock)
{
    if (lock.shared.exchange(true) || !_concurrent.load(std::memory_order_relaxed)) return;
    for (auto *frame = _objectFrames; frame; frame = frame->outer)
        if (&frame->lock == &lock) frame->take();
}

// Called before the first thread starts, and at startup by programs using C++, which may start threads of its own.
// Methods already running on shared objects took no lock, so they take it now
inline void _goConcurrent()
{
    if (_concurrent.load(std::memory_order_relaxed) || _concurrent.exchange(true)) return;
    for (auto *frame = _objectFrames; frame; frame = frame->outer)
        if (!frame->held && frame->lock.shared.load()) frame->take();
}

// lets go of every object lock while this thread waits. Declare it before the wait's own mutex lock,
// so the objects are taken back only after that one is released
struct _Released {
    std::vector<std::recursive_mutex *> was = _objectLocks;
    _Released() { for (auto i = was.rbegin(); i != was.rend(); ++i) (*i)->unlock(); }
    ~_Released() { for (auto *mtx : was) mtx->lock(); }
    _Released(const _Released &) = delete;
};

template <typename T> std::shared_ptr<T> shareObject(std::shared_ptr<T> object)
{
    _share(object->_daisyLock);
    return object;
}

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
    size_t pruneAt = 16; // next size of kids at which addChild drops the finished ones

    // handler.onFinish() callbacks: run by the thread once its function ends, so before any await does.
    // status: 0 returned, 1 error, 2 cancelled. result points at the thread's value, only with status 0
    using Then = std::function<void(Daisy::Integer status, const void *result, const Daisy::String *error)>;
    std::mutex mtx_then;
    std::vector<Then> then;
    bool returned = false;

    _Channel() : killchild(std::make_shared<std::atomic<bool>>(false)) {}

    void runThen(Daisy::Integer status, const void *result = nullptr, const Daisy::String *error = nullptr)
    {
        std::vector<Then> callbacks;
        {
            std::lock_guard<std::mutex> lock(mtx_then);
            returned = true;
            callbacks.swap(then);
        }
        for (auto &fn : callbacks) fn(status, result, error);
    }

    // Sets the kill flag and wakes the thread out of a blocking wait.
    // The waiter's mutex is taken before notifying, so a thread about to sleep cannot miss it
    void addChild(const std::shared_ptr<_Channel> &kid)
    {
        {
            std::lock_guard<std::mutex> lock(mtx_kids);
            // only when the list has doubled: a scan on every spawn is quadratic. A finished child stays
            // while it has children of its own, cancelling must still reach them
            if (kids.size() >= pruneAt) {
                std::erase_if(kids, [](auto &k) {
                    auto child = k.lock();
                    if (!child) return true;
                    std::lock_guard<std::mutex> inner(child->mtx_kids);
                    return child->ended.load() && child->kids.empty();
                });
                pruneAt = std::max<size_t>(16, 2 * kids.size());
            }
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

    // nullopt: timed out. An empty Optional: no parent, or the other thread finished with nothing left.
    // Throws if the awaiting thread is cancelled
    std::optional<Daisy::Optional<Daisy::String>> get(std::optional<Daisy::Integer> timeoutMs = std::nullopt) const;
    Daisy::Optional<Daisy::String> await() const { return *get(); }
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
        if (!isSpawned) return {std::make_shared<ReceiveFuture::State>(ReceiveFuture::State{nullptr, false, std::nullopt})};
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

} // namespace Threads
inline void _checkAfterWait() { Threads::checkAlive(); }
namespace Threads {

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

inline std::optional<Daisy::Optional<Daisy::String>> ReceiveFuture::get(std::optional<Daisy::Integer> timeoutMs) const
{
    checkAlive();
    if (!state) throw std::runtime_error("cannot await a future that was never given a value");
    if (!state->channel) return Daisy::Optional<Daisy::String>(); // no parent

    auto &ch = *state->channel;
    auto &queue = state->fromChild ? ch.s2m : ch.m2s;
    auto &mtx = state->fromChild ? ch.mtx_s2m : ch.mtx_m2s;
    auto &cv = state->fromChild ? ch.cv_s2m : ch.cv_m2s;

    _CancelWake wake(mtx, cv);
    auto &killed = activeSlaveChannel.channel->killchild;
    _Released released;
    std::unique_lock<std::mutex> lock(mtx);
    // a child that has ended and left nothing in the queue will never send again
    auto ready = [&] { return state->msg || !queue.empty() || killed->load() || (state->fromChild && ch.ended.load()); };
    if (!timeoutMs) cv.wait(lock, ready);
    else if (!cv.wait_for(lock, std::chrono::milliseconds(*timeoutMs), ready)) return std::nullopt;
    if (killed->load()) throw _CancelledException();
    if (!state->msg && queue.empty()) {
        return Daisy::Optional<Daisy::String>(); // the child has finished
    }
    if (!state->msg) {
        state->msg = std::move(queue.front());
        queue.pop();
        cv.notify_all(); // others may be awaiting this same future
    }
    return Daisy::Optional<Daisy::String>(*state->msg);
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