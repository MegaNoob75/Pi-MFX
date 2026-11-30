"""Optional guided calibration. Proposed settings stay temporary until Save."""
import statistics
import time
import uuid


def note_name(midi):
    return ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")[midi % 12] + str(midi // 12 - 1)


class Walkthrough:
    def __init__(self, profile, original, proposed, label):
        self.id = uuid.uuid4().hex
        self.profile = profile
        self.original, self.proposed = dict(original), dict(proposed)
        self.label = label[:100]
        self.stage = "ready"
        self.outcome = ""
        self.message = "Rest your picking hand on all strings to stop them ringing."
        self.noise = None
        self.levels = None
        self.pitch = None
        self.timing = None
        self.start_frame = None
        self.elapsed = 0
        self.readings = []
        self.total = self.clipped = self.matched = 0
        self.last_wall = time.monotonic()
        self.target = self.proposed["tuning"][0]

    def begin(self, stage):
        self.stage = stage
        self.outcome = ""
        self.start_frame = None
        self.elapsed = 0
        self.readings = []
        self.total = self.clipped = self.matched = 0
        self.last_wall = time.monotonic()

    def noise_finished(self, result):
        self.stage = "noise-result"
        self.noise = dict(result)
        self.outcome = "good" if result.get("ok") else "retry"
        self.message = ("Quiet level measured. Next we'll listen to your normal playing."
                        if result.get("ok") else "We couldn't measure a quiet input. Stop the strings, check the cable/input, and try again.")
        if result.get("ok"):
            self.proposed["gate"] = result["suggestedGate"]

    def feed(self, reading, frame, count, rate):
        self.last_wall = time.monotonic()
        if self.stage not in ("levels", "pitch"):
            return
        if self.start_frame is None:
            self.start_frame = frame
        self.elapsed = (frame + count - self.start_frame) / rate
        self.total += count
        if reading.get("clipped"):
            self.clipped += count
        if self.stage == "levels":
            self.readings.append(reading.get("rms", 0))
            if self.elapsed < 4:
                return
            ordered = sorted(self.readings)
            loud = ordered[int((len(ordered) - 1) * .9)]
            floor = self.noise["noiseRms"]
            clipping = self.clipped / max(1, self.total)
            good = clipping < .005 and loud > max(self.proposed["gate"] * 2, floor * 5)
            self.levels = {"ok": good, "signalRms": loud, "clippedPercent": round(clipping * 100, 1)}
            self.stage = "levels-result"
            self.outcome = "good" if good else "retry"
            if clipping >= .005:
                self.message = "Your input is too loud. Turn your interface's input gain down a little and try again."
            elif not good:
                self.message = "I'm not hearing enough guitar above the background. Check your cable, guitar volume and selected Pi-MFX input, then try again."
            else:
                self.message = "Your playing comes through clearly. You don't need to change your volume."
        else:
            if reading.get("valid"):
                self.readings.append(reading["midiFloat"])
                if abs(reading["midiFloat"] - self.target) <= .35:
                    self.matched += count
            if self.matched >= rate * .5:
                self.pitch = {"ok": True, "target": self.target}
                self.stage, self.outcome = "pitch-result", "good"
                self.message = "That note is coming through clearly. Note detection is ready."
            elif self.elapsed >= 8:
                heard = round(statistics.median(self.readings)) if self.readings else None
                self.pitch = {"ok": False, "target": self.target, "heard": heard}
                self.stage, self.outcome = "pitch-result", "retry"
                self.message = (f"We expected {note_name(self.target)} but heard {note_name(heard)}. Check the selected tuning and use Pi-MFX's Tuner if needed, then try again."
                                if heard is not None else "I couldn't get a clear note. Pluck just the lowest-pitched string, let it ring, and keep the other strings quiet.")

    def timing_finished(self, result):
        self.timing = dict(result)
        good = (result.get("completed") and result.get("timingSamples", 0) >= 8
                and result.get("timingSpreadMs") is not None and result["timingSpreadMs"] <= 40
                and result.get("suggestedOffsetMs") is not None and abs(result["suggestedOffsetMs"]) <= 250)
        self.stage = "timing-result"
        self.outcome = "good" if good else "retry"
        self.message = ("We have a consistent timing sample. You can review it, repeat it, or keep your existing timing setting."
                        if good else "Timing wasn't consistent enough to suggest a change. Try again, or skip this optional step.")

    def state(self):
        return {"id": self.id, "profile": self.profile, "stage": self.stage, "outcome": self.outcome,
                "message": self.message, "elapsed": round(self.elapsed, 1), "label": self.label,
                "targetName": note_name(self.target), "targetMidi": self.target,
                "noiseGood": bool(self.noise and self.noise.get("ok")),
                "levelsGood": bool(self.levels and self.levels.get("ok")),
                "pitchGood": bool(self.pitch and self.pitch.get("ok")),
                "timingAvailable": bool(self.timing and self.outcome == "good" and self.stage in ("timing-result", "review")),
                "timingSuggestedOffsetMs": self.timing.get("suggestedOffsetMs") if self.timing else None}
