#include "recorder/MultitrackRecorder.h"
#include "recorder/RecorderAutomation.h"
#include <algorithm>
#include <cmath>
#include <chrono>
#include <set>

namespace pimfx {
bool MultitrackRecorder::automationCommand(const Json& payload, std::string& error) {
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (!payload["lanes"].isArray() || payload["lanes"].size() > 128) { error = "automation supports up to 128 lanes"; return false; }
    if (!mixerCommand("validate", Json::object(), error, true)) return false;
    Json lanes = Json::array(); std::set<std::string> keys; size_t points = 0;
    for (auto lane : payload["lanes"].items()) {
        const auto id = lane["strip"].asString(), target = lane["target"].asString();
        const auto mode = lane["mode"].asString("read");
        if (mode != "read" && mode != "off") { error = "choose Read or Off for an authored envelope"; return false; }
        Json inserts; bool found = id == "master";
        if (found) inserts = projectSettings_["masterInserts"];
        if (const auto* track = findTrackUnlocked(id)) { if (!track->options["freezeTarget"].asString().empty() && mode != "off" && !lane["bypass"].asBool()) { error = "automate the audible render strip, or unfreeze the source first"; return false; } found = true; inserts = track->options["inserts"]; }
        for (const auto& bus : projectSettings_["buses"].items()) if (bus["id"].asString() == id) { found = true; inserts = bus["inserts"]; }
        if (!found || !keys.insert(id + "/" + target).second) { error = "choose a unique existing strip/parameter for each lane"; return false; }
        const auto anchor = lane["clip"].asString();
        if (!anchor.empty()) { const auto* clip = findClipUnlocked(anchor); if (!clip) { error = "choose an existing clip to anchor automation"; return false; } }
        double lo = 0, hi = 1.5;
        if (target == "pan") { lo = -1; hi = 1; }
        else if (target == "mute") hi = 1;
        else if (target.rfind("send:", 0) == 0) {
            const auto* track = findTrackUnlocked(id); bool exists = false;
            if (track) for (const auto& send : track->options["sends"].items()) if (send["bus"].asString() == target.substr(5)) exists = true;
            if (!exists) { error = "choose an existing track send"; return false; }
        } else if (target.rfind("fx:", 0) == 0 && target.size() > 5 && target[3] == ':' && target[2] >= '0' && target[2] <= '3') {
            const auto index = size_t(target[2] - '0'); const auto key = target.substr(4);
            if (index >= inserts.size() || !inserts.at(index)[key].isNumber() || !recorder_automation::parameter(inserts.at(index)["type"].asString(), key)) { error = "choose an existing numeric insert parameter"; return false; }
            lane.set("effectId", inserts.at(index)["id"]);
            if (key == "mix") hi = 1;
            else if (key == "feedback") hi = .9;
            else if (key == "ratio") { lo = 1; hi = 20; }
            else if (key == "threshold") { lo = -96; hi = 0; }
            else if (key == "highPass") { lo = 10; hi = 1000; }
            else if (key == "time") { const bool room = inserts.at(index)["type"].asString() == "reverb"; lo = room ? 20 : 1; hi = room ? 200 : 1500; }
            else if (key == "low" || key == "mid" || key == "high" || key == "makeup" || key == "drive") { lo = -24; hi = 24; }
            else { error = "this insert parameter is not automatable"; return false; }
        } else if (target != "level") { error = "unknown automation target"; return false; }
        if (!lane["points"].isArray() || lane["points"].size() > 1024 || (points += lane["points"].size()) > 8192) { error = "automation point limit reached (1024 per lane, 8192 total)"; return false; }
        Json ordered = Json::array(); auto sorted = lane["points"].items();
        for (const auto& point : sorted) if (!point["frame"].isNumber() || !std::isfinite(point["frame"].asDouble())) { error = "automation times must be finite sample positions"; return false; }
        std::sort(sorted.begin(), sorted.end(), [](const Json& a, const Json& b) { return a["frame"].asDouble() < b["frame"].asDouble(); });
        int64_t previous = -1;
        for (auto point : sorted) {
            const auto at = point["frame"].asDouble(-1), v = point["value"].asDouble(); const auto curve = point["curve"].asString("linear");
            if (!point["frame"].isNumber() || !std::isfinite(at) || at < 0 || at > double(projectSampleRate_) * 86400 || at != std::floor(at) || at <= previous
                || !point["value"].isNumber() || !std::isfinite(v) || v < lo || v > hi || (curve != "linear" && curve != "hold" && curve != "smooth")) { error = "automation points need unique sample positions, valid values and Linear/Hold/Smooth curves"; return false; }
            point.set("curve", target == "mute" ? "hold" : curve); ordered.push(point); previous = int64_t(at);
        }
        lane.set("points", ordered); lane.set("mode", mode); lanes.push(lane);
    }
    projectSettings_.set("automation", lanes); playbackMixer_.clear(); requestPlaybackReset(playbackPositionFrame_.load()); return true;
}
// A pass is one engine-owned transaction. UI/MIDI updates never perform disk
// writes or create a history node per point; Finish commits one durable edit.
bool MultitrackRecorder::automationPerform(const Json& payload, std::string& error) {
    std::lock_guard<std::mutex> lock(stateMutex_);
    const auto phase = payload["phase"].asString(), token = payload["token"].asString();
    if (phase == "start") {
        if (automationPass_ || recording() || finalizing_.load() || rendering_.load() || exporting_.load() || !playing() || loopEnabled_.load()) { error = "start non-looping playback and finish other work before an automation pass"; return false; }
        if (token.empty() || token.size() > 128 || payload["projectId"].asString() != projectId_ || !payload["revision"].isNumber() || payload["revision"].asDouble(-1) != double(revision_)) { error = "the project changed; retry the automation pass"; return false; }
        const auto mode = payload["mode"].asString();
        if (mode != "touch" && mode != "latch" && mode != "write" && mode != "override") { error = "choose Touch, Latch, Write or temporary Override"; return false; }
        if (!historyRoomUnlocked(error)) return false;
        const auto* lane = recorder_automation::find(projectSettings_["automation"], payload["strip"].asString(), payload["target"].asString());
        if (!lane) { error = "create a Read-enabled lane before recording automation"; return false; }
        auto pass = std::make_unique<AutomationPass>(); pass->token = token; pass->mode = mode; pass->strip = (*lane)["strip"].asString(); pass->target = (*lane)["target"].asString(); pass->base = pass->lane = *lane;
        pass->before = captureEditUnlocked("Record automation: " + pass->target); pass->began = pass->last = playbackPositionFrame_.load();
        if (!(*lane)["clip"].asString().empty()) { const auto* clip = findClipUnlocked((*lane)["clip"].asString()); if (!clip) { error = "automation anchor is missing"; return false; } pass->origin = clip->start; pass->length = clip->length; }
        if (pass->last < pass->origin || (pass->length != INT64_MAX && pass->last >= pass->origin + pass->length)) { error = "play inside the automation clip before recording its envelope"; return false; }
        recorder_automation::Curve curve(lane, pass->last, -96, 1500, pass->origin, pass->length); pass->value = curve.value(pass->last, payload["value"].asDouble());
        automationPositionFrame_.store(pass->last); automationPass_ = std::move(pass); automationPassActive_.store(true);
        if ((mode == "write" || mode == "override") && !updateAutomationUnlocked("touch", automationPass_->value, automationPass_->last, error)) { automationPass_.reset(); automationPassActive_.store(false); return false; }
        return true;
    }
    if (!automationPass_ && token == completedAutomationToken_ && (phase == "move" || phase == "release" || phase == "touch")) return true;
    if (!automationPass_ || token != automationPass_->token) { error = "this automation pass is no longer active"; return false; }
    const auto frame = std::max(automationPass_->last, automationPositionFrame_.load());
    if (phase == "finish" || phase == "cancel") return finishAutomationUnlocked(phase == "cancel", frame, error);
    if (!automationPass_->error.empty()) { error = "retry Finish or cancel this automation pass before continuing"; return false; }
    if (!playing()) { error = "playback stopped; finish this automation pass"; return false; }
    if (phase != "touch" && phase != "move" && phase != "release") { error = "unknown automation gesture"; return false; }
    if (phase != "release" && (!payload["value"].isNumber() || !std::isfinite(payload["value"].asDouble()))) { error = "automation needs a finite control value"; return false; }
    automationPass_->midiTouch = false;
    return updateAutomationUnlocked(phase, phase == "release" ? automationPass_->value : payload["value"].asDouble(), frame, error);
}

bool MultitrackRecorder::updateAutomationUnlocked(const std::string& phase, double value, int64_t frame, std::string& error) {
    // A rejected point must leave the last accepted gesture intact, so Finish
    // can still save it and Cancel can still restore the original envelope.
    auto& pass = *automationPass_;
    frame = std::max<int64_t>(0, std::max(pass.last, frame) - pass.origin);
    frame = std::min(frame, std::max<int64_t>(0, int64_t(projectSampleRate_) * 86400 - pass.origin - 2));
    if (pass.length != INT64_MAX) frame = std::min(frame, pass.length - 1);
    const auto limits = automationRangeUnlocked(pass); const auto lo = limits.first, hi = limits.second;
    if (!std::isfinite(value) || value < lo || value > hi) { error = "automation control value is outside its parameter range"; return false; }
    if (!pass.active && phase == "release") return true;
    const auto start = pass.active ? pass.start : frame;
    auto points = pass.active ? pass.points.items() : std::vector<Json>{};
    const auto step = std::max<int64_t>(1, projectSampleRate_ / 50);
    Json point = Json::object({{"frame", frame}, {"value", value}, {"curve", pass.target == "mute" ? "hold" : "linear"}});
    if (!points.empty() && (frame == points.back()["frame"].asInt64() || (points.size() > 1 && frame - points.back()["frame"].asInt64() < step))) points.back() = point;
    else { if (points.size() >= 512) { if (phase == "release") points.back() = point; else { error = "automation gesture reached 512 points; release and finish this pass"; return false; } } else points.push_back(point); }
    const bool close = phase == "release" && pass.mode == "touch";
    Json merged = Json::array(); recorder_automation::Curve original(&pass.base, std::max<int64_t>(0, start - 1));
    for (const auto& item : pass.base["points"].items()) if (item["frame"].asInt64() < start - 1) merged.push(item);
    if (start > 0) merged.push(Json::object({{"frame", start - 1}, {"value", original.value(start - 1, value)}, {"curve", "hold"}}));
    for (size_t index = 0; index < points.size(); ++index) { auto item = points[index]; if (index + 1 == points.size()) item.set("curve", "hold"); merged.push(item); }
    if (close) {
        const auto after = frame + 1; recorder_automation::Curve resume(&pass.base, after);
        auto curve = std::string("linear");
        for (const auto& item : pass.base["points"].items()) {
            if (item["frame"].asInt64() > after) break;
            curve = item["curve"].asString("linear");
        }
        // Returning from Touch must not turn a held mute/level into a ramp
        // toward the next authored point.
        merged.push(Json::object({{"frame", after}, {"value", resume.value(after, value)}, {"curve", pass.target == "mute" ? "hold" : curve}}));
        for (const auto& item : pass.base["points"].items()) if (item["frame"].asInt64() > after) merged.push(item);
    }
    size_t otherPoints = 0; for (const auto& lane : projectSettings_["automation"].items()) if (lane["strip"].asString() != pass.strip || lane["target"].asString() != pass.target) otherPoints += lane["points"].size();
    if (merged.size() > 1024 || merged.size() + otherPoints > 8192) { error = "captured automation exceeds the project point limit; cancel or reduce the lane first"; return false; }
    pass.start = start; pass.active = true;
    pass.points = Json::array(); for (const auto& item : points) pass.points.push(item);
    pass.last = frame + pass.origin; pass.value = value;
    pass.lane = pass.base; pass.lane.set("points", merged); pass.changed = true;
    if (close) { pass.base = pass.lane; pass.active = false; }
    Json lanes = Json::array(); for (const auto& lane : projectSettings_["automation"].items()) lanes.push(lane["strip"].asString() == pass.strip && lane["target"].asString() == pass.target ? pass.lane : lane); projectSettings_.set("automation", lanes);
    requestPlaybackReset(playbackPositionFrame_.load()); return true;
}

bool MultitrackRecorder::finishAutomationUnlocked(bool cancel, int64_t frame, std::string& error) {
    if (!automationPass_) return true; auto& pass = *automationPass_;
    if (cancel || pass.mode == "override") { restoreEditUnlocked(pass.before); completedAutomationToken_ = pass.token; automationPass_.reset(); automationPassActive_.store(false); requestPlaybackReset(playbackPositionFrame_.load()); return true; }
    if (pass.active) { const auto mode = pass.mode; pass.mode = "touch"; const bool ok = updateAutomationUnlocked("release", pass.value, frame, error); pass.mode = mode; if (!ok) { pass.error = error; return false; } }
    if (pass.changed) {
        Json lanes = Json::array(); for (const auto& lane : pass.before.settings["automation"].items()) lanes.push(lane["strip"].asString() == pass.strip && lane["target"].asString() == pass.target ? pass.lane : lane); projectSettings_.set("automation", lanes);
        const auto previousHistory = history_; const auto previousHead = historyHead_; const auto revision = revision_;
        pass.before.label = describeEditUnlocked("Automation " + pass.mode + " · " + pass.target, "automation/perform", Json::object({{"start", pass.began}, {"end", frame}}));
        pushUndoUnlocked(pass.before);
        if (!saveProjectUnlocked()) { restoreEditUnlocked(pass.before); history_ = previousHistory; historyHead_ = previousHead; revision_ = revision; error = lastError_; pass.error = error; requestPlaybackReset(playbackPositionFrame_.load()); return false; }
    }
    completedAutomationToken_ = pass.token; automationPass_.reset(); automationPassActive_.store(false); requestPlaybackReset(playbackPositionFrame_.load()); return true;
}

std::pair<double, double> MultitrackRecorder::automationRangeUnlocked(const AutomationPass& pass) {
    double lo = 0, hi = 1.5;
    if (pass.target == "pan") { lo = -1; hi = 1; } else if (pass.target == "mute") hi = 1;
    else if (pass.target.rfind("fx:", 0) == 0) {
        const auto parameter = pass.target.substr(4); lo = -24; hi = 24;
        if (parameter == "mix") { lo = 0; hi = 1; } else if (parameter == "feedback") { lo = 0; hi = .9; }
        else if (parameter == "threshold") { lo = -96; hi = 0; } else if (parameter == "ratio") { lo = 1; hi = 20; } else if (parameter == "highPass") { lo = 10; hi = 1000; }
        else if (parameter == "time") { Json inserts; if (pass.strip == "master") inserts = projectSettings_["masterInserts"]; if (const auto* track = findTrackUnlocked(pass.strip)) inserts = track->options["inserts"]; for (const auto& bus : projectSettings_["buses"].items()) if (bus["id"].asString() == pass.strip) inserts = bus["inserts"]; const bool room = inserts.at(size_t(pass.target[2] - '0'))["type"].asString() == "reverb"; lo = room ? 20 : 1; hi = room ? 200 : 1500; }
    }
    return {lo, hi};
}

bool MultitrackRecorder::automationControl(float normalized, std::string& error) {
    if (!automationPassActive_.load()) return true;
    std::lock_guard<std::mutex> transaction(commandMutex_);
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (!automationPass_ || !playing() || !automationPass_->error.empty()) return true;
    if (!std::isfinite(normalized)) { error = "invalid MIDI automation control value"; return false; }
    const auto limits = automationRangeUnlocked(*automationPass_);
    const double value = limits.first + std::clamp(double(normalized), 0., 1.) * (limits.second - limits.first);
    automationPass_->lastControlMs = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count(); automationPass_->midiTouch = true;
    return updateAutomationUnlocked("move", value, automationPositionFrame_.load(), error);
}

void MultitrackRecorder::serviceAutomation() {
    if (!automationPassActive_.load()) return;
    std::unique_lock<std::mutex> transaction(commandMutex_, std::try_to_lock); if (!transaction.owns_lock()) return;
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (!automationPass_ || !automationPass_->error.empty()) return;
    if (playing()) {
        const auto now = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
        if (automationPass_->mode == "touch" && automationPass_->active && automationPass_->midiTouch && now - automationPass_->lastControlMs >= 300) { std::string error; if (!updateAutomationUnlocked("release", automationPass_->value, automationPositionFrame_.load(), error)) { automationPass_->error = error; lastError_ = error; } }
        return;
    }
    std::string error; if (!finishAutomationUnlocked(false, automationPositionFrame_.load(), error)) lastError_ = error;
}
} // namespace pimfx
