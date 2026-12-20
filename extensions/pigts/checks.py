"""Guided input checks and calibration. All timing uses input frames."""
import math
import statistics
import time

KINDS = ("openStrings", "sustain", "repeated", "stop", "dynamics", "match", "bend", "timing")


class Checks:
    def __init__(self):
        self.active = None
        self.result = None
        self.noise = None
        self.noise_result = None

    def start(self, payload, config, simulated, profile=None):
        kind = payload.get("kind", "sustain")
        if kind not in KINDS:
            raise ValueError("unsupported input check")
        if config["mode"] == "chord" or (config["mode"] == "onset" and kind not in ("timing", "dynamics", "repeated")):
            raise ValueError("select single-note mode for this input check")
        target = payload.get("targetMidi", 40)
        cents = payload.get("targetCents", 100)
        duration = payload.get("duration", 10)
        if type(target) is not int or not 0 <= target <= 127 or type(cents) not in (int, float) or not math.isfinite(cents) or not -1200 <= cents <= 1200:
            raise ValueError("invalid pitch target")
        if type(duration) not in (int, float) or not math.isfinite(duration) or not 5 <= duration <= 60:
            raise ValueError("check duration must be 5–60 seconds")
        self.active = {"profile":profile,"kind": kind, "targetMidi": target, "targetCents": cents, "duration": duration,
                       "simulated": simulated, "startFrame": None, "elapsed": 0, "samples": 0, "good": 0,
                       "attacks": 0, "releases": 0, "errors": [], "timing": [], "levels": [],
                       "pitchTrace": [], "matchedStrings": [], "startedWall": time.monotonic(),
                       "lastInputWall": time.monotonic(), "tuning": list(config["tuning"]),
                       "rawTiming": [], "timingOffsetMs": config["timingOffsetMs"]}
        self.active.update(gate=config["gate"], silentSamples=0, clippedSamples=0, validSamples=0,
                           settings=dict(config), bpm=None)
        self.result = None

    def cancel(self, reason="Stopped by player"):
        if self.active:
            self.finish(False, reason)

    def gap(self):
        self.noise = None
        self.cancel("Input stream changed or dropped blocks; repeat this check")

    def noise_start(self):
        self.cancel("Noise calibration started")
        self.noise = {"startFrame": None, "levels": [], "lastInputWall": time.monotonic()}
        self.noise_result = None

    def tick(self):
        now = time.monotonic()
        if self.active and now - self.active["lastInputWall"] > 1:
            self.cancel("Input paused; reconnect and repeat this check")
        if self.noise and now - self.noise["lastInputWall"] > 1:
            self.noise = None
            self.noise_result = {"ok": False, "message": "No continuous input for noise calibration"}

    def feed(self, reading, frame, count, rate, playing):
        now = time.monotonic()
        if self.noise is not None:
            noise = self.noise
            noise["lastInputWall"] = now
            if noise["startFrame"] is None:
                noise["startFrame"] = frame
            noise["levels"].append(reading.get("rms", 0))
            if frame + count - noise["startFrame"] >= rate * 2:
                levels = sorted(noise["levels"])
                floor = levels[int((len(levels) - 1) * 0.95)]
                gate = max(0.0001, min(0.2, floor * 3.5))
                self.noise_result = {"ok": floor < 0.05, "noiseRms": floor, "suggestedGate": gate,
                                     "message": "Noise floor measured" if floor < 0.05 else "Input was too loud; mute the strings and repeat"}
                self.noise = None
        check = self.active
        if not check:
            return
        check["lastInputWall"] = now
        if check["startFrame"] is None:
            check["startFrame"] = frame
        check["elapsed"] = (frame + count - check["startFrame"]) / rate
        check["samples"] += count
        check["bpm"] = reading.get("bpm", check["bpm"])
        if reading.get("rms", 0) >= check["gate"]:
            check["levels"].append(reading["rms"])
        else:
            check["silentSamples"] += count
        if reading.get("clipped"):
            check["clippedSamples"] += count
        check["levels"] = check["levels"][-20000:]
        valid = reading.get("valid", False)
        target = check["targetMidi"] + (check["targetCents"] / 100 if check["kind"] == "bend" else 0)
        if valid:
            check["validSamples"] += count
            error = (reading["midiFloat"] - target) * 100
            check["errors"].append(error)
            check["errors"] = check["errors"][-20000:]
            check["pitchTrace"].append((check["elapsed"], reading["midiFloat"]))
            check["pitchTrace"] = check["pitchTrace"][-20000:]
            if abs(error) <= 20:
                check["good"] += count
            if check["kind"] == "openStrings":
                for index, note in enumerate(check["tuning"]):
                    if abs(reading["midiFloat"] - note) <= 0.20 and note not in check["matchedStrings"]:
                        check["matchedStrings"].append(note)
        for event in reading.get("events", []):
            if event["kind"] == "attack":
                check["attacks"] += 1
                if event["timingErrorMs"] is not None and playing:
                    error = event["timingErrorMs"]
                    check["timing"].append(error)
                    check["rawTiming"].append(error + check["timingOffsetMs"])
            elif event["kind"] == "release":
                check["releases"] += 1
        if check["elapsed"] >= check["duration"]:
            self.finish(True)

    def finish(self, completed, reason=""):
        check, self.active = self.active, None
        if not check:
            return
        errors, timing, levels = check["errors"], check["timing"], check["levels"]
        trace = check["pitchTrace"]
        ordered_levels = sorted(levels)
        lower = ordered_levels[int((len(levels) - 1) * .05)] if levels else 0
        upper = ordered_levels[int((len(levels) - 1) * .95)] if levels else 0
        crossings = sum((a[1] - check["targetMidi"]) * (b[1] - check["targetMidi"]) < 0 for a, b in zip(trace, trace[1:]))
        self.result = {"profile":check.get("profile"),"id": str(time.time_ns()), "kind": check["kind"], "completed": completed, "reason": reason,
                       "simulated": check["simulated"], "duration": round(check["elapsed"], 2),
                       "targetMidi": check["targetMidi"], "targetCents": check["targetCents"],
                       "settings": check["settings"], "bpm": check["bpm"],
                       "confidentInputPercent": round(check["validSamples"] * 100 / max(1, check["samples"]), 1),
                       "pitchAccuracyPercent": round(check["good"] * 100 / check["validSamples"], 1) if check["validSamples"] else None,
                       "inTargetPercent": round(check["good"] * 100 / max(1, check["samples"]), 1),
                       "pitchErrorCents": round(statistics.median(errors), 2) if errors else None,
                       "pitchSpreadCents": round(statistics.pstdev(errors), 2) if len(errors) > 1 else None,
                       "attacks": check["attacks"], "releases": check["releases"],
                       "attacksPerMinute": round(check["attacks"] * 60 / max(.01, check["elapsed"]), 1),
                       "silencePercent": round(check["silentSamples"] * 100 / max(1, check["samples"]), 1),
                       "clippedPercent": round(check["clippedSamples"] * 100 / max(1, check["samples"]), 1),
                       "matchedOpenPitches": len(check["matchedStrings"]), "openPitchTargets": len(set(check["tuning"])),
                       "timingBiasMs": round(statistics.median(timing), 2) if timing else None,
                       "timingSpreadMs": round(statistics.pstdev(timing), 2) if len(timing) > 1 else None,
                       "suggestedOffsetMs": round(statistics.median(check["rawTiming"]), 2) if len(timing) >= 8 else None,
                       "timingSamples": len(timing),
                       "levelRangeDb": round(20 * math.log10(upper / max(1e-6, lower)), 1) if levels else None,
                       "pitchCrossingsPerSecond": round(crossings / max(1, check["elapsed"]), 2),
                       "note": "Timing offset includes the player's timing bias; use physical loopback for objective I/O calibration."}

    def state(self):
        active = None
        if self.active:
            active = {key: self.active[key] for key in ("kind", "targetMidi", "targetCents", "elapsed", "duration", "attacks", "releases", "simulated")}
        return {"active": active, "result": self.result, "noiseRunning": self.noise is not None, "noiseResult": self.noise_result}
