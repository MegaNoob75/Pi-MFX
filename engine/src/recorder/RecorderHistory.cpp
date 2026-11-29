#include "recorder/MultitrackRecorder.h"
#include <algorithm>
#include <chrono>
#include <set>
#include <iomanip>
#include <sstream>

namespace pimfx {
// Derive descriptions from engine frame positions so every controller gets the
// same durable history names. UI text is never used as an arbitrary label.
std::string MultitrackRecorder::describeEditUnlocked(const std::string& label, const std::string& command, const Json& payload) const {
    const auto time = [&](int64_t frame) {
        const auto ms = std::max<int64_t>(0, (frame * 1000 + std::max(1u, projectSampleRate_) / 2) / std::max(1u, projectSampleRate_));
        std::ostringstream out; out << ms / 60000 << ':' << std::setfill('0') << std::setw(2) << ms / 1000 % 60;
        if (ms % 1000) out << '.' << std::setw(3) << ms % 1000;
        return out.str();
    };
    const auto range = [&](int64_t start, int64_t end) { return time(start) + "–" + time(end); };
    if (command == "automation/perform") return label + " " + range(payload["start"].asInt64(), payload["end"].asInt64());
    if (command == "selection/crop" || command == "selection/delete-range" || command == "selection/ripple-delete" || command == "selection/silence" || command == "production/take-comp") {
        const auto start = payload["start"].asInt64();
        const auto end = command == "selection/silence" ? start + payload["duration"].asInt64(payload["end"].asInt64() - start) : payload["end"].asInt64();
        const std::string action = command == "selection/crop" ? "Crop" : command == "selection/delete-range" ? (payload["clipboardCut"].asBool() ? "Cut" : "Delete")
            : command == "selection/ripple-delete" ? "Ripple delete" : command == "selection/silence" ? "Insert silence" : "Comp";
        return action + " " + range(start, end);
    }
    if (command == "production/process-apply" && !audioPreviewItems_.empty()) {
        const auto& clip = audioPreviewItems_.front().original;
        return "Apply " + audioPreview_["operation"].asString("audio process") + " " + range(clip.start, clip.start + clip.length);
    }
    if (command == "selection/move") {
        const Clip* clip = nullptr; const Track* target = nullptr;
        for (const auto& track : tracks_) { if (track.id == payload["track"].asString()) target = &track; for (const auto& item : track.clips) if (item.id == payload["anchor"].asString()) clip = &item; }
        if (clip && target) return "Move clips " + time(clip->start) + " → " + time(clip->start + payload["delta"].asInt64()) + " · " + target->name;
    }
    if (command == "selection/paste") return "Paste at " + time(payload["position"].asInt64());
    if (command == "clip/split") return "Split at " + time(payload["position"].asInt64());
    if (command == "project/settings") {
        if (payload.has("notes")) return "Edit recording notes";
        if (payload.has("tuning")) return "Set tuning: " + payload["tuning"].asString().substr(0, 64);
        if (payload.has("punchStart") || payload.has("punchEnd")) return "Punch range " + range(payload["punchStart"].asInt64(projectSettings_["punchStart"].asInt64()), payload["punchEnd"].asInt64(projectSettings_["punchEnd"].asInt64()));
        if (payload.has("loopEnabled") && !payload["loopEnabled"].asBool()) return "Disable loop";
        if (payload.has("loopStart") || payload.has("loopEnd") || payload["loopEnabled"].asBool())
            return "Loop " + range(payload["loopStart"].asInt64(projectSettings_["loopStart"].asInt64()), payload["loopEnd"].asInt64(projectSettings_["loopEnd"].asInt64()));
        if (payload.has("bpm")) { std::ostringstream out; out << "Tempo " << payload["bpm"].asDouble() << " BPM"; return out.str(); }
    }
    for (const auto& track : tracks_) for (const auto& clip : track.clips) if (clip.id == payload["id"].asString()) {
        if (command == "clip/trim") return "Trim " + range(clip.start + payload["trimStart"].asInt64(), clip.start + clip.length - payload["trimEnd"].asInt64());
        if (command == "clip/set" && payload.has("length") && payload["length"].asInt64() != clip.length) {
            const auto start = payload["start"].asInt64(clip.start);
            return "Trim " + range(start, start + payload["length"].asInt64());
        }
        if ((command == "clip/set" || command == "clip/move") && payload.has("start") && payload["start"].asInt64() != clip.start) return "Move " + time(clip.start) + " → " + time(payload["start"].asInt64());
        if (command == "clip/set" && payload.has("offset") && payload["offset"].asInt64() != clip.offset) return "Slip source to " + time(payload["offset"].asInt64());
        if (command == "clip/set" && payload.has("fadeIn")) return "Fade in " + time(payload["fadeIn"].asInt64()) + " at " + time(clip.start);
        if (command == "clip/set" && payload.has("fadeOut")) return "Fade out " + time(payload["fadeOut"].asInt64()) + " at " + time(clip.start + clip.length);
        if (command == "clip/set" && payload.has("gain")) return "Clip gain at " + time(clip.start);
        if (command == "clip/set" && payload.has("muted")) return std::string(payload["muted"].asBool() ? "Mute clip at " : "Unmute clip at ") + time(clip.start);
        if (command == "clip/set" && payload.has("locked")) return std::string(payload["locked"].asBool() ? "Lock clip at " : "Unlock clip at ") + time(clip.start);
        if (command == "clip/set" && payload.has("name")) return "Rename clip: " + payload["name"].asString().substr(0, 64);
        if (command == "clip/delete" || command == "clip/duplicate" || command == "clip/repeat") return label + " " + range(clip.start, clip.start + clip.length);
    }
    return label;
}
MultitrackRecorder::HistoryNode* MultitrackRecorder::historyNodeUnlocked(const std::string& id) {
    for (auto& node : history_) if (node.id == id) return &node;
    return nullptr;
}
const MultitrackRecorder::HistoryNode* MultitrackRecorder::historyNodeUnlocked(const std::string& id) const {
    for (const auto& node : history_) if (node.id == id) return &node;
    return nullptr;
}
void MultitrackRecorder::initializeHistoryUnlocked(const std::string& label) {
    history_.clear(); HistoryNode node; node.id = uniqueId("history"); node.label = label;
    node.created = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
    node.state = std::make_shared<EditState>(captureEditUnlocked(label)); historyHead_ = node.id; history_.push_back(std::move(node));
}
bool MultitrackRecorder::historyRoomUnlocked(std::string& error) const {
    if (history_.size() < kHistoryLimit) return true;
    error = "History is full. Remove an unused branch or keep only the current state in History before editing."; return false;
}
void MultitrackRecorder::pushUndoUnlocked(EditState before) {
    if (history_.empty()) initializeHistoryUnlocked("Project start");
    auto* parent = historyNodeUnlocked(historyHead_);
    parent->state = std::make_shared<EditState>(before);
    HistoryNode node; node.id = uniqueId("history"); node.parent = parent->id; node.label = before.label;
    node.created = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
    node.state = std::make_shared<EditState>(captureEditUnlocked(before.label));
    parent->preferred = node.id; historyHead_ = node.id; history_.push_back(std::move(node)); ++revision_;
}
bool MultitrackRecorder::checkoutHistoryUnlocked(const std::string& id, std::string& error) {
    const auto* target = historyNodeUnlocked(id);
    if (!target || !target->state) { error = "that history state is no longer available"; return false; }
    if (id == historyHead_) return true;
    const auto previous = history_; const auto previousHead = historyHead_;
    const auto current = captureEditUnlocked("History restore");
    const auto restored = target->state;
    // Remember the branch chosen at every fork on this state's path.
    auto child = id;
    for (size_t depth = 0; depth < history_.size(); ++depth) {
        const auto* entry = historyNodeUnlocked(child); if (!entry || entry->parent.empty()) break;
        const auto parent = entry->parent; historyNodeUnlocked(parent)->preferred = child; child = parent;
    }
    historyHead_ = id; restoreEditUnlocked(*restored); rebuildWaveformsUnlocked();
    if (!saveProjectUnlocked()) { history_ = previous; historyHead_ = previousHead; restoreEditUnlocked(current); requestPlaybackReset(playbackPositionFrame_.load()); error = lastError_; return false; }
    playbackPlaying_.store(false); playbackPaused_.store(true); pendingStopFrame_.store(-1);
    requestPlaybackReset(std::max<int64_t>(0, std::min(playbackPositionFrame_.load(), timelineFramesUnlocked())));
    ++revision_; retryProject_.clear(); retryBacking_.store(false); return true;
}
bool MultitrackRecorder::historyCommand(bool redo, std::string& error) {
    std::lock_guard<std::mutex> lock(stateMutex_);
    const auto* current = historyNodeUnlocked(historyHead_);
    if (!current) { error = "history is not available"; return false; }
    std::string target = redo ? current->preferred : current->parent;
    if (redo && target.empty()) for (const auto& node : history_) if (node.parent == current->id) target = node.id;
    if (target.empty()) { error = redo ? "nothing to redo" : "nothing to undo"; return false; }
    return checkoutHistoryUnlocked(target, error);
}
bool MultitrackRecorder::historyTreeCommand(const std::string& operation, const Json& payload, std::string& error) {
    std::lock_guard<std::mutex> lock(stateMutex_);
    if (operation == "checkout") return checkoutHistoryUnlocked(payload["id"].asString(), error);
    const auto previous = history_; const auto previousHead = historyHead_;
    if (operation == "checkpoint") {
        auto* node = historyNodeUnlocked(payload["id"].asString(historyHead_));
        if (!node) { error = "history state not found"; return false; }
        node->checkpoint = payload["name"].asString().substr(0, 128);
    } else if (operation == "prune") {
        if (!payload["confirmed"].asBool()) { error = "confirm removal of this history branch"; return false; }
        const auto id = payload["id"].asString();
        if (!historyNodeUnlocked(id)) { error = "history branch not found"; return false; }
        auto cursor = historyHead_;
        for (size_t depth = 0; depth < history_.size(); ++depth) {
            if (cursor == id) { error = "the current state and its ancestors cannot be removed as a branch"; return false; }
            const auto* node = historyNodeUnlocked(cursor); if (!node || node->parent.empty()) break; cursor = node->parent;
        }
        std::set<std::string> removed{id};
        for (size_t pass = 0; pass < history_.size(); ++pass) for (const auto& node : history_) if (removed.count(node.parent)) removed.insert(node.id);
        history_.erase(std::remove_if(history_.begin(), history_.end(), [&](const HistoryNode& node) { return removed.count(node.id); }), history_.end());
        for (auto& node : history_) if (removed.count(node.preferred)) node.preferred.clear();
    } else if (operation == "reset") {
        if (!payload["confirmed"].asBool()) { error = "confirm keeping only the current history state"; return false; }
        const auto* current = historyNodeUnlocked(historyHead_);
        if (!current) { error = "history is not available"; return false; }
        auto root = *current; root.parent.clear(); root.preferred.clear(); history_ = {root};
    } else { error = "unknown history action"; return false; }
    if (!saveProjectUnlocked()) { history_ = previous; historyHead_ = previousHead; error = lastError_; return false; }
    ++revision_; return true;
}
Json MultitrackRecorder::serializeHistoryUnlocked() const {
    Json nodes = Json::array();
    for (const auto& node : history_) if (node.state) nodes.push(Json::object({{"id", node.id}, {"parent", node.parent}, {"preferred", node.preferred},
        {"label", node.label}, {"checkpoint", node.checkpoint}, {"created", node.created},
        {"tracks", serializeTracks(node.state->tracks)}, {"settings", node.state->settings}}));
    return Json::object({{"head", historyHead_}, {"nodes", nodes}});
}
bool MultitrackRecorder::loadHistoryUnlocked(const Json& root, std::string& error) {
    history_.clear(); historyHead_.clear();
    const auto& tree = root["history"];
    if (tree.isObject()) {
        if (!tree["nodes"].isArray() || tree["nodes"].size() == 0 || tree["nodes"].size() > kHistoryLimit) { error = "invalid recorder history size"; return false; }
        std::set<std::string> ids; size_t roots = 0;
        for (const auto& item : tree["nodes"].items()) {
            HistoryNode node; node.id = item["id"].asString(); node.parent = item["parent"].asString(); node.preferred = item["preferred"].asString();
            node.label = item["label"].asString("Edit").substr(0, 128); node.checkpoint = item["checkpoint"].asString().substr(0, 128); node.created = item["created"].asInt64();
            if (node.id.empty() || node.id.size() > 128 || !ids.insert(node.id).second || !item["settings"].isObject() || !item["tracks"].isArray()) { error = "invalid recorder history node"; return false; }
            auto edit = std::make_shared<EditState>(); edit->settings = item["settings"]; edit->label = node.label;
            if (!parseTracks(item["tracks"], edit->tracks, error)) return false;
            node.state = edit; if (node.parent.empty()) ++roots; history_.push_back(std::move(node));
        }
        historyHead_ = tree["head"].asString();
        if (roots != 1 || !historyNodeUnlocked(historyHead_)) { error = "invalid history root or current state"; return false; }
        for (auto& node : history_) {
            std::set<std::string> seen; auto id = node.id;
            while (!id.empty()) { const auto* at = historyNodeUnlocked(id); if (!at || !seen.insert(id).second) { error = "history has a missing parent or cycle"; return false; } id = at->parent; }
            if (!node.preferred.empty()) { const auto* child = historyNodeUnlocked(node.preferred); if (!child || child->parent != node.id) node.preferred.clear(); }
        }
    } else {
        // Convert the old undo stack, current state and redo stack into one
        // initial branch. Future edits preserve all alternative descendants.
        std::vector<EditState> undo, redo;
        auto read = [&](const Json& source, std::vector<EditState>& out) {
            for (const auto& item : source.items()) {
                if (out.size() == 32) break; EditState edit; std::string ignored;
                if (parseTracks(item["tracks"], edit.tracks, ignored)) { edit.settings = item["settings"]; edit.label = item["label"].asString("Edit"); out.push_back(std::move(edit)); }
            }
        };
        read(root["undo"], undo); read(root["redo"], redo);
        const auto current = captureEditUnlocked("Project opened");
        initializeHistoryUnlocked("Project start");
        if (!undo.empty()) history_.front().state = std::make_shared<EditState>(undo.front());
        auto append = [&](const EditState& state, const std::string& label) {
            HistoryNode node; node.id = uniqueId("history"); node.parent = historyHead_; node.label = label;
            node.state = std::make_shared<EditState>(state); historyNodeUnlocked(historyHead_)->preferred = node.id;
            historyHead_ = node.id; history_.push_back(std::move(node));
        };
        for (size_t i = 0; i < undo.size(); ++i) append(i + 1 < undo.size() ? undo[i + 1] : current, undo[i].label);
        const auto head = historyHead_;
        for (auto it = redo.rbegin(); it != redo.rend(); ++it) append(*it, it->label);
        historyHead_ = head;
    }
    // The current project may also contain newly recovered capture audio.
    historyNodeUnlocked(historyHead_)->state = std::make_shared<EditState>(captureEditUnlocked(historyNodeUnlocked(historyHead_)->label));
    return true;
}
} // namespace pimfx
