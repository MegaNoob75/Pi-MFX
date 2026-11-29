#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <limits>
#include <string>

namespace pimfx::recorder_wave {
inline void u16(std::ostream& out, uint16_t n) { const char b[]{char(n), char(n >> 8)}; out.write(b, 2); }
inline void u32(std::ostream& out, uint32_t n) { const char b[]{char(n), char(n >> 8), char(n >> 16), char(n >> 24)}; out.write(b, 4); }
inline uint16_t get16(const unsigned char* b) { return uint16_t(b[0]) | uint16_t(b[1]) << 8; }
inline uint32_t get32(const unsigned char* b) { return uint32_t(b[0]) | uint32_t(b[1]) << 8 | uint32_t(b[2]) << 16 | uint32_t(b[3]) << 24; }
struct Format {
    unsigned rate = 48000, channels = 2, bits = 16;
    bool floating = false;
    unsigned stride() const { return channels * bits / 8; }
    uint64_t limit() const { return (uint64_t(UINT32_MAX) - 128) / stride(); }
};
inline void header(std::ostream& out, const Format& f, uint64_t frames) {
    const uint32_t bytes = static_cast<uint32_t>(frames * f.stride());
    out.write("RIFF", 4); u32(out, 36 + bytes + (bytes & 1)); out.write("WAVEfmt ", 8);
    u32(out, 16); u16(out, f.floating ? 3 : 1); u16(out, f.channels);
    u32(out, f.rate); u32(out, f.rate * f.stride()); u16(out, f.stride()); u16(out, f.bits);
    out.write("data", 4); u32(out, bytes);
}
inline void sample(std::ostream& out, float value, const Format& f) {
    if (!std::isfinite(value)) value = 0;
    if (f.floating) { uint32_t bits; std::memcpy(&bits, &value, 4); u32(out, bits); return; }
    value = std::max(-1.0f, std::min(1.0f, value));
    const int32_t integer = static_cast<int32_t>(std::llround(value * (f.bits == 24 ? 8388607.0 : 32767.0)));
    if (f.bits == 24) { const char b[]{char(integer), char(integer >> 8), char(integer >> 16)}; out.write(b, 3); }
    else u16(out, static_cast<uint16_t>(integer));
}
inline void frame(std::ostream& out, float left, float right, const Format& f) {
    sample(out, f.channels == 1 ? (left + right) * .5f : left, f);
    if (f.channels == 2) sample(out, right, f);
}
class Reader {
public:
    std::ifstream stream;
    Format format;
    int64_t frames = 0, data = 44, timestamp = -1;
    explicit Reader(const std::string& path, bool unfinished = false) : stream(path, std::ios::binary) {
        unsigned char root[12]{};
        if (!stream.read(reinterpret_cast<char*>(root), 12) || std::memcmp(root, "RIFF", 4) || std::memcmp(root + 8, "WAVE", 4)) { stream.setstate(std::ios::failbit); return; }
        bool fmt = false;
        for (unsigned chunk = 0; chunk < 64 && stream; ++chunk) {
            unsigned char head[8]{}; if (!stream.read(reinterpret_cast<char*>(head), 8)) break;
            const uint32_t size = get32(head + 4); const auto begin = stream.tellg();
            if (!std::memcmp(head, "fmt ", 4) && size >= 16) {
                unsigned char b[16]{}; if (!stream.read(reinterpret_cast<char*>(b), 16)) break;
                const unsigned tag = get16(b); format.channels = get16(b + 2); format.rate = get32(b + 4); format.bits = get16(b + 14); format.floating = tag == 3;
                fmt = (tag == 1 && (format.bits == 16 || format.bits == 24)) || (tag == 3 && format.bits == 32);
                fmt = fmt && (format.channels == 1 || format.channels == 2) && format.rate > 0 && get16(b + 12) == format.stride();
            } else if (!std::memcmp(head, "bext", 4) && size >= 346) {
                unsigned char b[346]{};
                if (!stream.read(reinterpret_cast<char*>(b), 346)) break;
                const uint64_t reference = uint64_t(get32(b + 338)) | uint64_t(get32(b + 342)) << 32;
                if (reference <= uint64_t(INT64_MAX)) timestamp = static_cast<int64_t>(reference);
            } else if (!std::memcmp(head, "data", 4) && fmt) {
                data = static_cast<int64_t>(begin);
                stream.seekg(0, std::ios::end); const int64_t physical = static_cast<int64_t>(stream.tellg()) - data;
                frames = std::max<int64_t>(0, unfinished ? physical : std::min<int64_t>(physical, size)) / format.stride();
                stream.seekg(data); valid_ = true; return;
            }
            stream.seekg(begin + std::streamoff(size) + std::streamoff(size & 1));
        }
        stream.setstate(std::ios::failbit);
    }
    explicit operator bool() const { return valid_; }
    bool at(int64_t index, float& left, float& right) {
        if (!valid_ || index < 0 || index >= frames) return false;
        if (index < cacheStart_ || index >= cacheStart_ + cacheFrames_) {
            cacheStart_ = index / 1024 * 1024;
            stream.clear(); stream.seekg(data + cacheStart_ * format.stride());
            stream.read(reinterpret_cast<char*>(cache_.data()), static_cast<std::streamsize>(std::min<int64_t>(1024, frames - cacheStart_) * format.stride()));
            cacheFrames_ = static_cast<int64_t>(stream.gcount()) / format.stride();
        }
        if (index >= cacheStart_ + cacheFrames_) return false;
        const auto* b = cache_.data() + (index - cacheStart_) * format.stride();
        left = decode(b); right = format.channels == 2 ? decode(b + format.bits / 8) : left; return true;
    }
private:
    float decode(const unsigned char* b) const {
        if (format.floating) { const uint32_t bits = get32(b); float n; std::memcpy(&n, &bits, 4); return std::isfinite(n) ? n : 0; }
        if (format.bits == 16) return static_cast<int16_t>(get16(b)) / 32768.0f;
        const int32_t n = int32_t(uint32_t(b[0]) | uint32_t(b[1]) << 8 | uint32_t(b[2]) << 16);
        return (n & 0x800000 ? n - 0x1000000 : n) / 8388608.0f;
    }
    bool valid_ = false;
    int64_t cacheStart_ = -1, cacheFrames_ = 0;
    std::array<unsigned char, 8192> cache_{};
};
inline bool patch(const std::string& path, const Format& format, uint64_t frames) {
    if (frames > format.limit()) return false;
    std::fstream out(path, std::ios::binary | std::ios::in | std::ios::out); if (!out) return false;
    header(out, format, frames);
    if ((frames * format.stride()) & 1) { out.seekp(44 + frames * format.stride()); out.put(0); }
    out.flush(); return static_cast<bool>(out);
}
} // namespace pimfx::recorder_wave
