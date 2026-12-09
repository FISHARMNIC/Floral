#include "runtime.hpp"
#include <cstdio>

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
CALLABLE_METHOD(String, exec, const String& path)
    FILE *pipe = popen(path.c_str(), "r");
    if (!pipe) return "";
    String result;
    char tmp[256];
    while (fgets(tmp, sizeof(tmp), pipe)) {
        result += tmp;
    }
    pclose(pipe);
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
