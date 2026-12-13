#pragma once

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <mutex>
#include <type_traits>
#include <vector>

#include "Types.hpp"
#include "../threading/Channel.hpp"
#include "Local.hpp"

template<typename>
struct is_std_vector : std::false_type {};

template<typename T, typename A>
struct is_std_vector<std::vector<T,A>> : std::true_type {};

namespace Daisy {

// One condition variable for all shared variables, notified after writes while a waitUntil() is blocked
// shortcut: any write wakes every waitUntil() to re-check, upgrade to per-variable waiter lists if many waiters contend
struct _Writes {
    std::mutex mtx;
    std::condition_variable cv;
    uint64_t epoch = 0;
    std::atomic<int> waiters{0};
};
inline _Writes _writes;
// set while this thread evaluates a waitUntil() condition: its reads through with() are not writes
inline thread_local bool _checkingCondition = false;

// Declared before a variable's lock, so it notifies after the lock is released
struct _WriteNotice {
    ~_WriteNotice()
    {
        if (_checkingCondition || _writes.waiters.load() == 0) return;
        std::lock_guard<std::mutex> lock(_writes.mtx);
        ++_writes.epoch;
        _writes.cv.notify_all();
    }
};

namespace Threads {

// Blocks until condition() is true. It is re-checked after each write to any shared variable
template <typename F> void waitUntil(F condition)
{
    checkAlive();
    struct Waiting {
        Waiting() { ++_writes.waiters; }
        ~Waiting() { --_writes.waiters; }
    } waiting;
    _CancelWake wake(_writes.mtx, _writes.cv);
    auto &killed = activeSlaveChannel.channel->killchild;

    while (true) {
        uint64_t seen;
        {
            std::lock_guard<std::mutex> lock(_writes.mtx);
            seen = _writes.epoch;
        }
        {
            struct Checking {
                bool before = _checkingCondition;
                Checking() { _checkingCondition = true; }
                ~Checking() { _checkingCondition = before; }
            } checking;
            if (condition()) return;
        }
        _Released released;
        std::unique_lock<std::mutex> lock(_writes.mtx);
        _writes.cv.wait(lock, [&] { return _writes.epoch != seen || killed->load(); });
        if (killed->load()) throw _CancelledException();
    }
}

} // namespace Threads

template <typename T> 
struct Signal
{
    // behind a pointer so copies (struct fields, shared struct reads) are the same signal
    struct State {
        std::mutex cv_mutex;
        std::condition_variable cv;
        std::conditional_t<!std::is_same_v<T, void>, T, std::monostate> val{};
        unsigned long gen = 0; // bumped by notify() to release the blocked waiters
        int waiting = 0;       // waiters blocked in block()
        bool pending = false;  // notify() with nobody waiting; the next wait() consumes it
    };
    std::shared_ptr<State> state = std::make_shared<State>();

    // Both helpers require state->cv_mutex to be held, and block() a _CancelWake on it
    void block(std::unique_lock<std::mutex> &lock) const
    {
        if (state->pending) {
            state->pending = false;
            return;
        }
        unsigned long start = state->gen;
        ++state->waiting;
        auto &killed = Threads::activeSlaveChannel.channel->killchild;
        while (state->gen == start) {
            if (killed->load()) {
                --state->waiting;
                throw _CancelledException();
            }
            state->cv.wait(lock);
        }
        --state->waiting;
    }

    void release() const
    {
        if (state->waiting == 0) state->pending = true;
        else ++state->gen;
        state->cv.notify_all();
    }

    template <typename U = T>
    std::enable_if_t<!std::is_same_v<U, void>, U> wait() const
    {
        Threads::checkAlive();
        _Released released;
        Threads::_CancelWake wake(state->cv_mutex, state->cv);
        std::unique_lock<std::mutex> lock(state->cv_mutex);
        block(lock);
        return deepCopy(state->val);
    }

    template <typename U = T>
    std::enable_if_t<std::is_same_v<U, void>> wait() const
    {
        Threads::checkAlive();
        _Released released;
        Threads::_CancelWake wake(state->cv_mutex, state->cv);
        std::unique_lock<std::mutex> lock(state->cv_mutex);
        block(lock);
    }

    template <typename U = T>
    std::enable_if_t<!std::is_same_v<U, void>> notify(U nv = U{}) const
    {
        Threads::checkAlive();
        std::lock_guard<std::mutex> lock(state->cv_mutex);
        state->val = deepCopy(nv); // the notifier keeps its own lists
        release();
    }

    template <typename U = T>
    std::enable_if_t<std::is_same_v<U, void>> notify() const
    {
        Threads::checkAlive();
        std::lock_guard<std::mutex> lock(state->cv_mutex);
        release();
    }
};


template <typename T> struct _SharedData {
    T value;
    // recursive: `s = "${s}b"` reads s while modify() already holds the lock
    mutable std::recursive_mutex mtx;

    // for the operations that run no user code, so no thread can start during them
    std::unique_lock<std::recursive_mutex> quick() const
    {
        if (!_concurrent.load(std::memory_order_relaxed)) return {};
        return std::unique_lock<std::recursive_mutex>(mtx);
    }

    _SharedData() : value() {}
    // every write deep copies: a nested list or struct must not stay reachable without the lock
    _SharedData(T val) : value(deepCopy(val)) {}

    void set(const T &newValue)
    {
        Threads::checkAlive();
        _WriteNotice notice;
        auto lock = quick();

        value = deepCopy(newValue);
    }

    // Returns a deep copy: a reference, or a nested list, would be read after the lock is released
    T get() const
    {
        Threads::checkAlive();
        auto lock = quick();

        return deepCopy(value);
    }

    // `list[i]` read: copies the one item, not the whole list
    auto at(long long i) const requires is_std_vector<T>::value
    {
        Threads::checkAlive();
        auto lock = quick();
        return deepCopy(static_cast<typename T::value_type>(Daisy::at(value, i)));
    }

    // returns the new value, so `x += 1` works inside an expression
    template <typename F>
    T modify(F fn)
    {
        Threads::checkAlive();
        _WriteNotice notice;
        std::lock_guard<std::recursive_mutex> lock(mtx);

        value = deepCopy(fn(value));
        return deepCopy(value);
    }

    // `x.compareSet(expected, new)`: sets new and returns true only if the value equals expected, in one step
    bool compareSet(const T &expected, const T &newValue)
    {
        Threads::checkAlive();
        _WriteNotice notice;
        auto lock = quick();
        if (!(value == expected)) return false;
        value = deepCopy(newValue);
        return true;
    }

    // `x.setIfChanged(new)`: sets new and returns true only if the value differs from it, in one step
    bool setIfChanged(const T &newValue)
    {
        Threads::checkAlive();
        _WriteNotice notice;
        auto lock = quick();
        if (value == newValue) return false;
        value = deepCopy(newValue);
        return true;
    }

    // Runs fn on the value while holding the lock. Used for builtins such as push
    template <typename F>
    decltype(auto) with(F fn)
    {
        Threads::checkAlive();
        _WriteNotice notice;
        std::lock_guard<std::recursive_mutex> lock(mtx);
        return fn(value);
    }

    template <typename U = T, typename F>
    typename std::enable_if<is_std_vector<U>::value>::type setAt(size_t i, F fn)
        requires std::ranges::range<U>
    {
        Threads::checkAlive();
        _WriteNotice notice;
        std::lock_guard<std::recursive_mutex> lock(mtx);

        Daisy::at(value, i) = deepCopy(fn(Daisy::at(value, i)));
    }

    template <typename MemberPtr, typename F>
    void setProperty(MemberPtr field, F fn)
        requires std::is_class_v<T> && std::is_member_pointer_v<MemberPtr>
    {
        Threads::checkAlive();
        _WriteNotice notice;
        std::lock_guard<std::recursive_mutex> lock(mtx);

        value.*field = deepCopy(fn(value.*field));
    }

    // `lock(x):` holds it for the whole block; get, set, modify and with inside the block re-enter it
    std::unique_lock<std::recursive_mutex> lock() const
    {
        Threads::checkAlive();
        return std::unique_lock<std::recursive_mutex>(mtx);
    }
};

// A shared Int, Float, Bool or Byte needs no lock: reads and writes are atomic, and an update such as `x = x + 1`
// is a compare-and-swap loop. Same methods as the locked one, so generated code does not change.
// shortcut: under contention modify() runs fn again, so a call inside the update expression can run more than once;
// upgrade to the locked version for updates with calls if that shows up
template <typename T> concept _LockFree = std::is_same_v<T, Integer> || std::is_same_v<T, Float> || std::is_same_v<T, Bool> || std::is_same_v<T, Byte>;

template <typename T> requires _LockFree<T> struct _SharedData<T> {
    std::atomic<T> value;

    _SharedData() : value(T{}) {}
    _SharedData(T val) : value(val) {}

    void set(const T &newValue)
    {
        Threads::checkAlive();
        _WriteNotice notice;
        value.store(newValue);
    }

    T get() const
    {
        Threads::checkAlive();
        return value.load();
    }

    template <typename F>
    T modify(F fn)
    {
        Threads::checkAlive();
        _WriteNotice notice;
        T old = value.load(), next;
        do next = static_cast<T>(fn(old)); while (!value.compare_exchange_weak(old, next));
        return next;
    }

    // `x = x + n` on a shared Int: one atomic add, which contending threads do not have to retry
    T add(T n) requires std::is_same_v<T, Integer>
    {
        Threads::checkAlive();
        _WriteNotice notice;
        return static_cast<T>(static_cast<uint64_t>(value.fetch_add(n)) + static_cast<uint64_t>(n));
    }

    // a Float compares by its bits here, so a NaN can match itself
    bool compareSet(T expected, const T &newValue)
    {
        Threads::checkAlive();
        _WriteNotice notice;
        return value.compare_exchange_strong(expected, newValue);
    }

    bool setIfChanged(const T &newValue)
    {
        Threads::checkAlive();
        _WriteNotice notice;
        return value.exchange(newValue) != newValue;
    }

    // builtins on a number only read it
    template <typename F>
    decltype(auto) with(F fn)
    {
        Threads::checkAlive();
        T current = value.load();
        return fn(current);
    }
};

template <typename T> using _Shared = std::shared_ptr<_SharedData<T>>;

// Shared (wrapped) types
using SharedInteger = _Shared<Integer>;
using SharedString = _Shared<String>;
using SharedFloat = _Shared<Float>;
using SharedBool = _Shared<Bool>;
using SharedByte = _Shared<Byte>;

template <typename T> using SharedList = _Shared<List<T>>;

// A shared variable declared without a value
template <typename S> S defaultShared()
{
    return std::make_shared<typename S::element_type>();
}

template <typename T> auto NewShared(const T &value)
{
    if constexpr (std::is_same_v<std::decay_t<T>, const char *> ||
                  std::is_array_v<T>) {
        return std::make_shared<_SharedData<String>>(String(value));
    }
    else {
        return std::make_shared<_SharedData<T>>(value);
    }
}
} // namespace Daisy
