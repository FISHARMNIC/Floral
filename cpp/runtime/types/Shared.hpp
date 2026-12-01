#pragma once

#include <mutex>
#include <type_traits>
#include <vector>

#include "Types.hpp"
#include "../threading/Channel.hpp"

template<typename>
struct is_std_vector : std::false_type {};

template<typename T, typename A>
struct is_std_vector<std::vector<T,A>> : std::true_type {};

namespace Daisy {

template <typename T> 
struct Signal
{
    std::mutex cv_mutex;
    std::condition_variable cv;
    std::conditional_t<!std::is_same_v<T, void>, T, std::monostate> val{};
    unsigned long gen = 0; // bumped by notify() to release the blocked waiters
    int waiting = 0;       // waiters blocked in block()
    bool pending = false;  // notify() with nobody waiting; the next wait() consumes it

    // Both helpers require cv_mutex to be held
    void block(std::unique_lock<std::mutex> &lock)
    {
        if (pending) {
            pending = false;
            return;
        }
        unsigned long start = gen;
        ++waiting;
        cv.wait(lock, [&] { return gen != start; });
        --waiting;
    }

    void release()
    {
        if (waiting == 0) pending = true;
        else ++gen;
        cv.notify_all();
    }

    template <typename U = T>
    std::enable_if_t<!std::is_same_v<U, void>, U> wait()
    {
        Threads::checkAlive();
        std::unique_lock<std::mutex> lock(cv_mutex);
        block(lock);
        return val;
    }

    template <typename U = T>
    std::enable_if_t<std::is_same_v<U, void>> wait()
    {
        Threads::checkAlive();
        std::unique_lock<std::mutex> lock(cv_mutex);
        block(lock);
    }

    template <typename U = T>
    std::enable_if_t<!std::is_same_v<U, void>> notify(U nv = U{})
    {
        Threads::checkAlive();
        std::lock_guard<std::mutex> lock(cv_mutex);
        val = nv;
        release();
    }

    template <typename U = T>
    std::enable_if_t<std::is_same_v<U, void>> notify()
    {
        Threads::checkAlive();
        std::lock_guard<std::mutex> lock(cv_mutex);
        release();
    }
};


template <typename T> struct _SharedData {
    T value;
    // recursive: `s = "${s}b"` reads s while modify() already holds the lock
    std::recursive_mutex mtx;

    _SharedData(T val) : value(val) {}

    void set(const T &newValue)
    {
        Threads::checkAlive();
        std::lock_guard<std::recursive_mutex> lock(mtx);

        value = newValue;
    }

    // Returns a copy: a reference would be read after the lock is released
    T get()
    {
        Threads::checkAlive();
        std::lock_guard<std::recursive_mutex> lock(mtx);

        return value;
    }

    template <typename F>
    void modify(F fn)
    {
        Threads::checkAlive();
        std::lock_guard<std::recursive_mutex> lock(mtx);

        value = fn(value);
    }

    // Runs fn on the value while holding the lock. Used for builtins such as push
    template <typename F>
    decltype(auto) with(F fn)
    {
        Threads::checkAlive();
        std::lock_guard<std::recursive_mutex> lock(mtx);
        return fn(value);
    }

    template <typename U = T, typename F>
    typename std::enable_if<is_std_vector<U>::value>::type setAt(size_t i, F fn)
        requires std::ranges::range<U>
    {
        Threads::checkAlive();
        std::lock_guard<std::recursive_mutex> lock(mtx);

        value[i] = fn(value[i]);
    }

    template <typename MemberPtr, typename F>
    void setProperty(MemberPtr field, F fn)
        requires std::is_class_v<T> && std::is_member_pointer_v<MemberPtr>
    {
        Threads::checkAlive();
        std::lock_guard<std::recursive_mutex> lock(mtx);

        value.*field = fn(value.*field);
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
