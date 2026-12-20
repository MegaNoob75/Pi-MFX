#include "extensions/ExtensionHost.h"
#include "core/Paths.h"
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdlib>
#include <cstring>
#if defined(__linux__)
#include <cerrno>
#include <csignal>
#include <fcntl.h>
#include <poll.h>
#include <spawn.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <unistd.h>
extern char** environ;
#endif

namespace pimfx {

ExtensionHost::ExtensionHost(std::string dataRoot) : root_(std::move(dataRoot)) {}
ExtensionHost::~ExtensionHost() { stop(); }

bool ExtensionHost::launch(std::string& error) {
#if defined(__linux__)
    if (process_ > 0) {
        if (waitpid(process_, nullptr, WNOHANG) == 0) return true;
        process_ = -1; // already reaped; never signal a potentially reused PID
        closeHelper();
    }
    const char* overridePath = std::getenv("PIMFX_EXTENSION_HOST");
    std::string helper = overridePath ? overridePath : "/usr/local/share/pimfx/extensions/host.py";
    if (!fileExists(helper) && !overridePath) helper = "extensions/host.py";
    if (!fileExists(helper)) { error = "extension host is missing; update Pi-MFX on the Pi"; return false; }
    int toChild[2], fromChild[2];
    if (pipe2(toChild, O_CLOEXEC) != 0) { error = "could not create extension control pipe"; return false; }
    if (pipe2(fromChild, O_CLOEXEC) != 0) {
        close(toChild[0]); close(toChild[1]); error = "could not create extension reply pipe"; return false;
    }
    posix_spawn_file_actions_t actions;
    posix_spawn_file_actions_init(&actions);
    posix_spawn_file_actions_adddup2(&actions, toChild[0], STDIN_FILENO);
    posix_spawn_file_actions_adddup2(&actions, fromChild[1], STDOUT_FILENO);
    std::string data = joinPath(root_, "extensions");
    char* args[] = {const_cast<char*>("/usr/bin/python3"), const_cast<char*>("-I"),
        helper.data(), const_cast<char*>("--root"), data.data(), nullptr};
    pid_t child = -1;
    const int result = posix_spawn(&child, args[0], &actions, nullptr, args, environ);
    posix_spawn_file_actions_destroy(&actions);
    close(toChild[0]); close(fromChild[1]);
    if (result != 0) {
        close(toChild[1]); close(fromChild[0]); error = "could not start Python extension host"; return false;
    }
    process_ = child; input_ = toChild[1]; output_ = fromChild[0]; received_.clear();
    fcntl(input_, F_SETFL, O_NONBLOCK); fcntl(output_, F_SETFL, O_NONBLOCK);
    return true;
#else
    error = "application extensions run on Raspberry Pi OS/Linux; use the standalone Pi-GTS simulator here";
    return false;
#endif
}

void ExtensionHost::closeHelper() {
    enabled_.store(false, std::memory_order_release);
    { std::lock_guard<std::mutex> lock(endpointMutex_); endpoint_.clear(); }
#if defined(__linux__)
    if (input_ >= 0) close(input_);
    if (output_ >= 0) close(output_);
    if (process_ > 0) {
        // The helper owns the extension child and handles termination itself.
        kill(process_, SIGTERM);
        for (int i = 0; i < 200; ++i) {
            if (waitpid(process_, nullptr, WNOHANG) != 0) { process_ = -1; break; }
            std::this_thread::sleep_for(std::chrono::milliseconds(20));
        }
        if (process_ > 0) { kill(process_, SIGKILL); waitpid(process_, nullptr, 0); }
    }
#endif
    process_ = input_ = output_ = -1; received_.clear();
}

void ExtensionHost::stop() {
    std::lock_guard<std::mutex> lock(rpcMutex_);
    closeHelper(); { std::lock_guard<std::mutex> wakeLock(senderWakeMutex_); stopping_.store(true); } senderWake_.notify_all();
    if (sender_.joinable()) sender_.join();
}

Json ExtensionHost::request(const std::string& action, const Json& payload, std::string& error) {
    std::lock_guard<std::mutex> lock(rpcMutex_);
    error.clear();
    if (!launch(error)) return Json::object();
#if defined(__linux__)
    const std::string line = Json::object({{"action", action}, {"payload", payload}}).dump() + "\n";
    if (line.size() > 12u * 1024u * 1024u) { error = "extension request exceeds 12 MiB"; return Json(); }
    const std::string serviceCommand = action == "service" ? payload["command"].asString() : "";
    const bool lifecycle = action == "install" || action == "install-bundled" || action == "rollback" || action == "uninstall";
    const bool workerChange = action == "start" || action == "stop" || action == "enable" || action == "disable";
    const int timeoutSeconds = lifecycle ? 120 : workerChange ? 30
        : serviceCommand.rfind("repertoire/", 0) == 0 || serviceCommand.rfind("backup/", 0) == 0 ? 25 : 12;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(timeoutSeconds);
    size_t offset = 0;
    while (std::chrono::steady_clock::now() < deadline) {
        pollfd descriptor{offset < line.size() ? input_ : output_,
            static_cast<short>(offset < line.size() ? POLLOUT : POLLIN), 0};
        if (poll(&descriptor, 1, 50) < 0) { if (errno == EINTR) continue; break; }
        if (descriptor.revents & (POLLERR | POLLHUP | POLLNVAL)) break;
        if (!descriptor.revents) continue;
        if (offset < line.size()) {
            const auto count = write(input_, line.data() + offset, line.size() - offset);
            if (count > 0) offset += static_cast<size_t>(count);
            else if (errno != EAGAIN && errno != EINTR) break;
        } else {
            char buffer[8192];
            const auto count = read(output_, buffer, sizeof(buffer));
            if (count == 0) break;
            if (count < 0) { if (errno == EAGAIN || errno == EINTR) continue; break; }
            received_.append(buffer, static_cast<size_t>(count));
            if (received_.size() > 12u * 1024u * 1024u) break;
            const auto end = received_.find('\n');
            if (end == std::string::npos) continue;
            std::string parseError;
            Json reply = Json::parse(received_.substr(0, end), &parseError);
            received_.erase(0, end + 1);
            if (!parseError.empty() || !reply.isObject()) break;
            const std::string endpoint = reply["audioSocket"].asString();
            wireVersion_.store(reply["audioProtocol"].asInt(1) == 2 ? 2u : 1u, std::memory_order_relaxed);
            { std::lock_guard<std::mutex> endpointLock(endpointMutex_); endpoint_ = endpoint; }
            enabled_.store(!endpoint.empty(), std::memory_order_release);
            if (!endpoint.empty() && !sender_.joinable()) {
                stopping_.store(false); sender_ = std::thread(&ExtensionHost::sendAudio, this);
            }
            if (!reply["ok"].asBool()) error = reply["error"].asString("extension request failed");
            Json result = reply["result"];
            if (result.isObject()) result.set("audioBridge", audioStatus());
            return result;
        }
    }
    closeHelper(); error = "extension host stopped responding; Pi-MFX audio is unaffected";
#endif
    return Json::object();
}

void ExtensionHost::capture(const float* input, unsigned frames, unsigned rate, float gain,
                            int64_t timeline, double bpm, bool playing,unsigned beats,unsigned unit) noexcept {
    const uint64_t start = audioFrame_; audioFrame_ += frames;
    if (!enabled_.load(std::memory_order_acquire) || !streamRequested_.load(std::memory_order_acquire) || !input || !rate) return;
    const uint64_t now = static_cast<uint64_t>(std::chrono::duration_cast<std::chrono::nanoseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count());
    for (unsigned offset = 0; offset < frames; offset += maximumFrames) {
        AudioPacket packet;
        packet.frame = start + offset; packet.timelineFrame = timeline + offset;
        packet.sampleRate = rate; packet.count = std::min(maximumFrames, frames - offset); packet.bpm = bpm;
        packet.callbackTimeNs = now - static_cast<uint64_t>(frames - offset) * 1000000000ull / rate;
        packet.flags = playing ? 1u : 0u;
        packet.reserved = (beats << 8) | unit; // Optional v2 meter metadata; older workers ignore it.
        for (unsigned i = 0; i < packet.count; ++i) {
            const float sample = input[offset + i] * gain;
            packet.samples[i] = std::isfinite(sample) ? sample : 0.0f;
        }
        if (!audio_.push(packet)) dropped_.fetch_add(1, std::memory_order_relaxed);
    }
}

void ExtensionHost::sendAudio() {
#if defined(__linux__)
    static_assert(offsetof(AudioPacket, samples) == 56, "audio protocol header layout changed");
    int fd = -1;
    std::string boundPath;
    while (!stopping_.load(std::memory_order_relaxed)) {
        {
            std::unique_lock<std::mutex> lock(senderWakeMutex_);
            senderWake_.wait(lock, [this] { return stopping_.load() || streamRequested_.load(); });
        }
        if (stopping_.load()) break;
        std::string path;
        { std::lock_guard<std::mutex> lock(endpointMutex_); path = endpoint_; }
        const std::string returnPath = path.empty() ? "" : path + ".host";
        if (boundPath != returnPath) {
            if (fd >= 0) close(fd);
            if (!boundPath.empty()) unlink(boundPath.c_str());
            fd = -1; boundPath.clear();
            if (!returnPath.empty() && returnPath.size() < sizeof(sockaddr_un::sun_path)) {
                fd = socket(AF_UNIX, SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
                sockaddr_un local{}; local.sun_family = AF_UNIX;
                std::memcpy(local.sun_path, returnPath.c_str(), returnPath.size() + 1);
                if (fd >= 0 && bind(fd, reinterpret_cast<sockaddr*>(&local), sizeof(local)) == 0) boundPath = returnPath;
                else { if (fd >= 0) close(fd); fd = -1; }
            }
        }
        AudioPacket packet;
        // Keep at most ~20 ms of analysis audio; never replay a long backlog.
        std::array<AudioPacket, 16> batch;
        size_t count = 0;
        while (count < batch.size() && audio_.pop(packet)) batch[count++] = packet;
        if (count && fd >= 0 && !path.empty() && path.size() < sizeof(sockaddr_un::sun_path)) {
            sockaddr_un address{}; address.sun_family = AF_UNIX;
            std::memcpy(address.sun_path, path.c_str(), path.size() + 1);
            const auto& newest = batch[count - 1];
            for (size_t i = 0; i < count; ++i) {
                auto& block = batch[i];
                if (newest.frame - block.frame > block.sampleRate / 50u) { ++dropped_; continue; }
                block.version = wireVersion_.load(std::memory_order_relaxed);
                const size_t headerBytes = block.version == 2 ? 56 : 40;
                iovec pieces[2]{{&block, headerBytes}, {block.samples.data(), block.count * sizeof(float)}};
                msghdr message{}; message.msg_name = &address; message.msg_namelen = sizeof(address);
                message.msg_iov = pieces; message.msg_iovlen = 2;
                const auto bytes = headerBytes + block.count * sizeof(float);
                if (sendmsg(fd, &message, MSG_DONTWAIT | MSG_NOSIGNAL) == static_cast<ssize_t>(bytes)) ++sent_;
                else ++dropped_;
            }
        } else if (count) dropped_.fetch_add(static_cast<uint32_t>(count));
        if (fd >= 0) {
            // Event IPC is serviced here, never on the realtime callback or API queue.
            char buffer[16384];
            for (int i = 0; i < 8; ++i) {
                sockaddr_un source{}; socklen_t length = sizeof(source);
                const auto bytes = recvfrom(fd, buffer, sizeof(buffer), MSG_DONTWAIT,
                    reinterpret_cast<sockaddr*>(&source), &length);
                if (bytes <= 0) break;
                if (source.sun_family != AF_UNIX || std::string(source.sun_path, strnlen(source.sun_path, sizeof(source.sun_path))) != path) continue;
                std::string error;
                const Json event = Json::parse(std::string(buffer, static_cast<size_t>(bytes)), &error);
                if (!error.empty() || event["type"].asString() != "gtsDetection") continue;
                std::lock_guard<std::mutex> lock(eventMutex_);
                if (eventListener_) eventListener_(event);
            }
        }
        const bool idle = path.empty() || !streamRequested_.load(std::memory_order_relaxed);
        std::this_thread::sleep_for(std::chrono::milliseconds(idle ? 25 : 1));
    }
    if (fd >= 0) close(fd);
    if (!boundPath.empty()) unlink(boundPath.c_str());
#endif
}

Json ExtensionHost::audioStatus() const {
    return Json::object({{"enabled", enabled_.load()}, {"sentBlocks", sent_.load()},
        {"droppedBlocks", dropped_.load()}, {"protocol", 2}, {"streamRequested", streamRequested_.load()}, {"maximumBlockFrames", maximumFrames},
        {"monitoringBuffersAdded", 0}, {"transport", "bounded-local-datagram"}});
}

void ExtensionHost::setEventListener(std::function<void(const Json&)> listener) {
    std::lock_guard<std::mutex> lock(eventMutex_); eventListener_ = std::move(listener);
}

} // namespace pimfx
