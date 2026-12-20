#include "transport/MetronomeCues.h"
#include "transport/MusicalTransport.h"
#include <algorithm>
#include <cmath>

namespace pimfx {
bool MetronomeCues::command(const Json& payload,std::string& error) {
    std::lock_guard<std::mutex> lock(mutex_);
    const auto action=payload["action"].asString("set"), token=payload["token"].asString();
    if(token.empty() || token.size()>64) {error="musical cues need an ownership token";return false;}
    if(action=="renew") {
        if(!configured_ || token!=token_) {error="musical cue ownership changed";return false;}
        renewedAt_=std::chrono::steady_clock::now();renewal_.fetch_add(1,std::memory_order_release);return true;
    }
    if(action=="clear") {
        if(!configured_) return true;
        if(token!=token_) {error="musical cue ownership changed";return false;}
        if(!queue_.push(Program{})) {error="musical cue queue is busy";return false;}
        configured_=false;token_.clear();return true;
    }
    if(action!="set") {error="unknown musical cue action";return false;}
    if(configured_ && token!=token_ && std::chrono::steady_clock::now()-renewedAt_<std::chrono::seconds(3)) {error="another activity owns musical cues";return false;}
    Program next;next.enabled=true;
    next.start=payload["startQuarter"].asDouble(-1);next.end=payload["endQuarter"].asDouble(-1);next.cycle=payload["cycleQuarters"].asDouble(0);
    if(!std::isfinite(next.start)||!std::isfinite(next.end)||!std::isfinite(next.cycle)||next.start<1||next.start>256||next.end<=next.start||next.end-next.start>1024||next.cycle<=0||next.cycle>256) {
        error="invalid musical cue bounds";return false;
    }
    const auto& cues=payload["cues"];
    if(!cues.isArray()||cues.size()>192) {error="musical cues support at most 192 events";return false;}
    for(size_t i=0;i<cues.size();++i) {
        const auto& value=cues.at(i);const int voice=value["voice"].asInt(-1);
        Cue cue;cue.beat=value["quarter"].asDouble(-1);cue.frequency=value["frequency"].asFloat(1320);cue.gain=value["gain"].asFloat(.12f);cue.seconds=value["seconds"].asFloat(value["duration"].asFloat(.03f));
        if(voice<0||voice>2||next.count[voice]>=64||!std::isfinite(cue.beat)||!std::isfinite(cue.frequency)||!std::isfinite(cue.gain)||!std::isfinite(cue.seconds)||cue.beat<0||cue.beat>=next.cycle||cue.frequency<30||cue.frequency>2500||cue.gain<0||cue.gain>.25f||cue.seconds<.005f||cue.seconds>.5f) {
            error="invalid musical cue event";return false;
        }
        next.cues[voice][next.count[voice]++]=cue;
    }
    for(unsigned voice=0;voice<3;++voice) {
        auto& track=next.cues[voice];std::sort(track.begin(),track.begin()+next.count[voice],[](const Cue& a,const Cue& b){return a.beat<b.beat;});
        for(unsigned i=1;i<next.count[voice];++i) if(track[i].beat-track[i-1].beat<1e-7) {error="duplicate events in a musical cue voice";return false;}
    }
    if(!queue_.push(next)) {error="musical cue queue is busy";return false;}
    configured_=true;token_=token;renewedAt_=std::chrono::steady_clock::now();renewal_.fetch_add(1,std::memory_order_release);return true;
}

Json MetronomeCues::state() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return Json::object({{"configured",configured_},{"leaseAlive",live_.load(std::memory_order_acquire)},{"token",token_}});
}

void MetronomeCues::clearExpired() {
    std::lock_guard<std::mutex> lock(mutex_);
    if(configured_ && std::chrono::steady_clock::now()-renewedAt_>=std::chrono::seconds(3) && queue_.push(Program{})) {
        configured_=false;token_.clear();
    }
}

void MetronomeCues::beginBlock(unsigned frames,unsigned rate) noexcept {
    Program next;
    for(unsigned i=0;i<4 && queue_.pop(next);++i) {audio_=next;leaseFrames_=audio_.enabled?static_cast<int64_t>(rate)*3:0;}
    const uint32_t renewal=renewal_.load(std::memory_order_acquire);
    if(renewal!=appliedRenewal_) {appliedRenewal_=renewal;if(audio_.enabled)leaseFrames_=static_cast<int64_t>(rate)*3;}
    if(leaseFrames_>0)leaseFrames_=std::max<int64_t>(0,leaseFrames_-frames);
    live_.store(audio_.enabled&&leaseFrames_>0,std::memory_order_release);
}

bool MetronomeCues::countingIn(const TransportBlock& block,unsigned offset) const noexcept {
    return static_cast<double>(block.timelineAt(offset))/(block.framesPerSecond*60/block.bpm)<audio_.start;
}

float MetronomeCues::sample(const TransportBlock& block,unsigned offset) const noexcept {
    if(!audio_.enabled||leaseFrames_<=0||!block.playing)return 0;
    const double quarterFrames=block.framesPerSecond*60/block.bpm;
    const double at=block.timelineAt(offset)/quarterFrames;
    if(at<audio_.start||at>=audio_.end)return 0;
    const double elapsed=at-audio_.start,cycleNumber=std::floor(elapsed/audio_.cycle),phase=elapsed-cycleNumber*audio_.cycle;
    double result=0;
    for(unsigned voice=0;voice<3;++voice) {
        const unsigned count=audio_.count[voice];if(!count)continue;
        const auto& cues=audio_.cues[voice];unsigned low=0,high=count;
        while(low<high) {const unsigned mid=(low+high)/2;if(cues[mid].beat<=phase)low=mid+1;else high=mid;}
        if(low==0&&cycleNumber==0)continue;
        const auto& cue=cues[low?low-1:count-1];
        const double age=(phase-cue.beat+(low?0:audio_.cycle))*60/block.bpm;
        if(age<0||age>=cue.seconds)continue;
        const double envelope=1-age/cue.seconds;
        result+=cue.gain*envelope*envelope*std::sin(6.283185307179586*cue.frequency*age);
    }
    return static_cast<float>(result);
}
}
