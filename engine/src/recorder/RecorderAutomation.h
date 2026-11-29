#pragma once
#include "core/Json.h"
#include <algorithm>
#include <cmath>
#include <string>

namespace pimfx::recorder_automation {
inline bool parameter(const std::string& type, const std::string& key) {
    if (key == "mix") return true;
    if (type == "eq") return key == "highPass" || key == "low" || key == "mid" || key == "high";
    if (type == "compressor") return key == "threshold" || key == "ratio" || key == "makeup";
    if (type == "gate" || type == "limiter") return key == "threshold";
    if (type == "drive") return key == "drive";
    if (type == "delay" || type == "reverb") return key == "time" || key == "feedback";
    return false;
}

// A cursor caches the current segment: playback advances it only at a point
// boundary, avoiding JSON searches and allocations for every audio sample.
class Curve {
    const std::vector<Json>* points_ = nullptr;
    size_t index_ = 0;
    int64_t first_ = 0, next_ = INT64_MAX, origin_ = 0, length_ = INT64_MAX;
    double from_ = 0, to_ = 0, inverse_ = 0, lo_, hi_;
    int shape_ = 0;
    void cache() {
        const auto& point = (*points_)[index_]; first_ = point["frame"].asInt64(); from_ = point["value"].asDouble(); to_ = from_; next_ = INT64_MAX; inverse_ = 0;
        const auto curve = point["curve"].asString("linear"); shape_ = curve == "hold" ? 0 : curve == "smooth" ? 2 : 1;
        if (index_ + 1 < points_->size()) { const auto& following = (*points_)[index_ + 1]; next_ = following["frame"].asInt64(); to_ = following["value"].asDouble(); if (next_ > first_) inverse_ = 1. / double(next_ - first_); }
    }
public:
    Curve(const Json* lane, int64_t frame, double lo = -96, double hi = 1500, int64_t origin = 0, int64_t length = INT64_MAX) : origin_(origin), length_(length), lo_(lo), hi_(hi) {
        frame -= origin_;
        if (!lane || (*lane)["points"].size() == 0 || (*lane)["points"].size() > 1024) return;
        points_ = &(*lane)["points"].items();
        const auto at = std::upper_bound(points_->begin(), points_->end(), frame, [](int64_t time, const Json& point) { return time < point["frame"].asInt64(); });
        index_ = at == points_->begin() ? 0 : size_t(at - points_->begin() - 1); cache();
    }
    double value(int64_t frame, double fallback) {
        frame -= origin_;
        if (!points_ || (length_ != INT64_MAX && (frame < 0 || frame >= length_))) return fallback;
        while (frame >= next_ && index_ + 1 < points_->size()) { ++index_; cache(); }
        double t = std::clamp((frame - first_) * inverse_, 0., 1.);
        if (shape_ == 0) t = 0; else if (shape_ == 2) t = t * t * (3 - 2 * t);
        const double result = from_ + (to_ - from_) * t;
        return std::isfinite(result) ? std::clamp(result, lo_, hi_) : fallback;
    }
};
inline const Json* find(const Json& lanes, const std::string& strip, const std::string& target) {
    size_t count = 0;
    for (const auto& lane : lanes.items()) {
        if (++count > 128) break;
        if (lane["strip"].asString() == strip && lane["target"].asString() == target && lane["mode"].asString("read") == "read" && !lane["bypass"].asBool()) return &lane;
    }
    return nullptr;
}
inline double value(const Json& lanes, const std::string& strip, const std::string& target, int64_t frame, double fallback) {
    const auto lo = target == "pan" ? -1. : target == "level" || target == "mute" || target.rfind("send:", 0) == 0 ? 0. : -96.;
    const auto hi = target == "pan" || target == "mute" ? 1. : target == "level" || target.rfind("send:", 0) == 0 ? 1.5 : 1500.;
    Curve curve(find(lanes, strip, target), frame, lo, hi); return curve.value(frame, fallback);
}
inline Json inserts(const Json& original, const Json& lanes, const std::string& strip, int64_t frame) {
    Json result = Json::array(); size_t index = 0;
    for (auto fx : original.items()) {
        for (const auto& item : original.at(index).members()) if (item.second.isNumber()) fx.set(item.first, value(lanes, strip, "fx:" + std::to_string(index) + ":" + item.first, frame, item.second.asDouble()));
        result.push(fx); ++index;
    }
    return result;
}
} // namespace pimfx::recorder_automation
