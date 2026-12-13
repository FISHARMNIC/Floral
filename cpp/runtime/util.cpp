#include "runtime.hpp"
#include <csignal>
#include <fcntl.h>
#include <poll.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

// @todo some of these should just be inline in hpp

namespace Daisy {

namespace Threads {
    thread_local SlaveChannel activeSlaveChannel(std::make_shared<_Channel>());
};

namespace util {

_Local<List<String>> strsplit(const String &s, const String &delim)
{
    List<String> result;
    size_t start = 0, end = s.find(delim);
    while (end != String::npos) {
        result.push_back(s.substr(start, end - start));
        start = end + delim.size();
        end = s.find(delim, start);
    }
    result.push_back(s.substr(start));
    return _Local<List<String>>(std::move(result));
}

Integer strlength(const String &s) { return static_cast<Integer>(s.size()); }

String strslice(const String &s, Integer start, Integer end)
{
    Integer len = static_cast<Integer>(s.size());
    if (start < 0)
        start = std::max<Integer>(0, len + start);
    if (end < 0)
        end = len;
    start = std::min(start, len);
    end = std::min(end, len);
    if (end <= start)
        return "";
    return s.substr(static_cast<size_t>(start),
                    static_cast<size_t>(end - start));
}

Integer strindexof(const String &s, const String &find)
{
    auto found = s.find(find);
    return found == std::string::npos ? -1 : static_cast<Integer>(found);
}

String strat(const String &s, Integer i)
{
    Integer len = static_cast<Integer>(s.size());
    if (i < 0)
        i = len + i;
    return String(1, s.at(static_cast<size_t>(i)));
}

static String strpadding(const String &s, Integer length, const String &fill)
{
    String pad;
    if (fill.empty() || length <= static_cast<Integer>(s.size())) return pad;
    while (pad.size() < static_cast<size_t>(length) - s.size()) pad += fill;
    pad.resize(static_cast<size_t>(length) - s.size());
    return pad;
}

String strpadstart(const String &s, Integer length, const String &fill) { return strpadding(s, length, fill) + s; }
String strpadend(const String &s, Integer length, const String &fill) { return s + strpadding(s, length, fill); }


} // namespace util

namespace builtin {
namespace file {

CALLABLE_METHOD(String, read, const String &file)
    try {
        std::uintmax_t size = std::filesystem::file_size(file);
        String content(size, '\0');
        std::ifstream in(file);
        in.read(&content[0], size);
        return content;
    }
    catch (...) {
        return "";
    }
}

String _exe_path;

CALLABLE_METHOD(String, resolve, const String &filename)
    static auto exe_parent_path =
        std::filesystem::path(_exe_path).parent_path();
    return (exe_parent_path / filename).string();
}

CALLABLE_METHOD(Bool, write, const String &path, const String &content)
    try {
        std::ofstream out(path, std::ios::out | std::ios::trunc);
        out << content;
        return out.good();
    }
    catch (...) {
        return false;
    }
}

CALLABLE_METHOD(Bool, append, const String &path, const String &content)
    try {
        std::ofstream out(path, std::ios::app);
        out << content;
        return out.good();
    }
    catch (...) {
        return false;
    }
}

CALLABLE_METHOD(Bool, exists, const String &path)
    return std::filesystem::exists(path);
}

CALLABLE_METHOD(Bool, fileDelete, const String &path)
    try {
        return std::filesystem::remove(path);
    }
    catch (...) {
        return false;
    }
}

CALLABLE_METHOD(Bool, mkdir, const String &path)
    try {
        return std::filesystem::create_directories(path);
    }
    catch (...) {
        return false;
    }
}

CALLABLE_METHOD(Integer, size, const String &path)
    try {
        return static_cast<Integer>(std::filesystem::file_size(path));
    }
    catch (...) {
        return -1;
    }
}

CALLABLE_METHOD(_Local<List<String>>, list, const String &path)
    List<String> result;
    try {
        for (const auto &entry : std::filesystem::directory_iterator(path)) {
            result.push_back(entry.path().filename().string());
        }
    }
    catch (...) {
    }
    return _Local<List<String>>(std::move(result));
}

} // namespace file

namespace process {

// The commands of spawned threads run in process groups of their own, so that a cancel kills everything they
// started. A signal to the program (Ctrl-C) no longer reaches them by itself and is passed on
// shortcut: only the first 64 running at once get it
static std::atomic<pid_t> _groups[64];

static void _passOn(int sig)
{
    for (auto &group : _groups)
        if (pid_t pid = group.load()) kill(-pid, sig);
    signal(sig, SIG_DFL);
    raise(sig);
}

static void _catchSignals()
{
    for (int sig : {SIGINT, SIGTERM, SIGHUP, SIGQUIT}) {
        struct sigaction now {};
        if (sigaction(sig, nullptr, &now) == 0 && now.sa_handler == SIG_DFL) signal(sig, _passOn);
    }
}

CALLABLE_METHOD(String, exec, const String& path)
    // the main thread is never cancelled, its command stays in the program's group
    const bool cancellable = Threads::activeSlaveChannel.isSpawned;
    auto killed = Threads::activeSlaveChannel.channel->killchild;

    int fds[2];
    pid_t pid = 0;
    {
        // or a command started by another thread inherits this pipe, and it stays open until that one ends
        static std::mutex starting;
        std::lock_guard<std::mutex> lock(starting);
        if (pipe(fds) != 0) return "";
        fcntl(fds[0], F_SETFD, FD_CLOEXEC);
        fcntl(fds[1], F_SETFD, FD_CLOEXEC);

        posix_spawn_file_actions_t files;
        posix_spawnattr_t attributes;
        posix_spawn_file_actions_init(&files);
        posix_spawnattr_init(&attributes);
        posix_spawn_file_actions_adddup2(&files, fds[1], STDOUT_FILENO);
        if (cancellable) {
            static std::once_flag once;
            std::call_once(once, _catchSignals);
            posix_spawnattr_setflags(&attributes, POSIX_SPAWN_SETPGROUP);
            posix_spawnattr_setpgroup(&attributes, 0);
            // reading the terminal from another group would stop the command for good
            if (isatty(STDIN_FILENO)) posix_spawn_file_actions_addopen(&files, STDIN_FILENO, "/dev/null", O_RDONLY, 0);
        }
        const char *argv[] = {"sh", "-c", path.c_str(), nullptr};
        if (posix_spawn(&pid, "/bin/sh", &files, &attributes, const_cast<char *const *>(argv), environ) != 0) pid = 0;
        posix_spawn_file_actions_destroy(&files);
        posix_spawnattr_destroy(&attributes);
        close(fds[1]);
    }
    if (!pid) {
        close(fds[0]);
        return "";
    }

    std::atomic<pid_t> *slot = nullptr;
    if (cancellable)
        for (auto &group : _groups) {
            pid_t free = 0;
            if (group.compare_exchange_strong(free, pid)) {
                slot = &group;
                break;
            }
        }
    bool stopped = false;
    auto stopIfCancelled = [&] {
        if (!cancellable || stopped || !killed->load()) return;
        kill(-pid, SIGKILL);
        stopped = true;
    };

    String result;
    char tmp[4096];
    pollfd output{fds[0], POLLIN, 0};
    while (!stopped) {
        stopIfCancelled();
        if (stopped || poll(&output, 1, cancellable ? 20 : -1) <= 0) continue;
        ssize_t got = read(fds[0], tmp, sizeof(tmp));
        if (got > 0) result.append(tmp, static_cast<std::size_t>(got));
        else if (got == 0 || errno != EINTR) break;
    }
    close(fds[0]);

    // the command may go on after closing its output. Wait in growing steps, so a finished one costs nothing
    int status = 0;
    for (useconds_t pause = 20;;) {
        pid_t ended = waitpid(pid, &status, cancellable && !stopped ? WNOHANG : 0);
        if (ended == pid || (ended < 0 && errno != EINTR)) break;
        stopIfCancelled();
        if (ended == 0 && !stopped) usleep(pause), pause = std::min<useconds_t>(2 * pause, 20000);
    }
    if (slot) slot->store(0);
    if (cancellable && killed->load()) throw _CancelledException();
    return result;
}
} // namespace process

namespace web {
CALLABLE_METHOD(String, fetch, const String &url)
    // single quotes stop the shell from running anything inside the url
    String quoted = "'";
    for (char c : url) {
        if (c == '\'') quoted += "'\\''";
        else quoted += c;
    }
    quoted += "'";
    return Daisy::builtin::process::exec("curl -s -- " + quoted);
}
}
} // namespace builtin

} // namespace Daisy
