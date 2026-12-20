"""Audio-frame based practice state machine; no browser-arrival-time scoring."""
import math
import statistics
import time
import uuid


class Session:
    def __init__(self, plan, profile, simulated, detector_config):
        self.id = uuid.uuid4().hex
        self.plan = plan
        self.config = plan["settings"]
        self.profile = profile
        self.simulated = simulated
        self.original_detector = dict(detector_config)
        self.mode = self.config["mode"]
        self.active = True
        self.result = None
        self.index = 0
        self.round = 1
        self.bpm = self.config["bpm"]
        self.awaiting_tempo = False
        self.clock = self.mode == "timed" or self.config["click"]
        self.origin = None
        self.round_origin = None
        self.entered = None
        self.frame = 0
        self.rate = 48000
        self.elapsed = 0
        self.count_in = 0
        self.pending_attack = None
        self.new_note = None
        self.stable_since = None
        self.wrong_since = None
        self.attempt_key = None
        self.graded_key = None
        self.slot_uncertain = False
        self.last_hit_frame = -1
        self.last_wall = time.monotonic()
        self.started = time.time()
        self.correct = self.wrong = self.missed = self.ungraded = self.attacks = self.streak = self.best_streak = 0
        self.round_correct = self.round_wrong = self.round_missed = self.round_ungraded = 0
        self.active_frames = 0
        self.timing = []
        self.responses = []
        self.by_note = {}
        self.feedback = "Play when you're ready" if self.mode != "timed" else "Waiting for the Pi-MFX clock"
        self.feedback_kind = "ready"
        self.feedback_id = 0
        self.revision = 0
        self.clean_bpm = 0
        self.hints = 0
        self.last_accepted_midi = None

    def _feedback(self, message, kind):
        self.feedback = message; self.feedback_kind = kind; self.feedback_id += 1

    def target(self):
        return self.plan["steps"][self.index] if self.index < len(self.plan["steps"]) else None

    def _clear_attempt(self, frame):
        self.entered = frame
        self.pending_attack = self.new_note = self.stable_since = self.wrong_since = None
        self.attempt_key = self.graded_key = None
        self.slot_uncertain = False

    def _expected(self):
        return self.round_origin + self.index * self.rate * 60 / self.bpm / self.config["notesPerBeat"]

    def _advance(self, frame):
        self.index += 1; self.revision += 1
        if self.index < len(self.plan["steps"]):
            self._clear_attempt(frame)
            return
        graded = self.round_correct + self.round_missed
        accuracy = self.round_correct / max(1, graded) if self.mode == "timed" else self.round_correct / max(1, self.round_correct + self.round_wrong)
        coverage = graded / max(1, graded + self.round_ungraded)
        if self.mode == "timed" and accuracy >= .9 and coverage >= .75 and self.round_wrong <= max(1, len(self.plan["steps"]) // 10):
            self.clean_bpm = max(self.clean_bpm, self.bpm)
        if self.round >= self.config["rounds"]:
            self.finish(True)
            return
        previous_bpm = self.bpm
        if self.config["ladder"] and self.mode == "timed":
            if accuracy >= .9 and coverage >= .75 and not self.round_wrong:
                self.bpm = min(self.config["maximumBpm"], self.bpm + self.config["ladderStep"])
            elif accuracy < .65 and coverage >= .75:
                self.bpm = max(30, self.bpm - self.config["ladderStep"])
        self.round += 1; self.index = 0
        self.round_correct = self.round_wrong = self.round_missed = self.round_ungraded = 0
        self._clear_attempt(frame)
        if self.mode == "timed":
            self.round_origin = None
            self.awaiting_tempo = self.bpm != previous_bpm
            self._feedback("Updating the engine click" if self.awaiting_tempo else "Next round — listen to the count-in", "ready")

    def feed(self, reading, frame, count, rate, timeline, bpm, playing, gate):
        if not self.active:
            return
        self.last_wall = time.monotonic()
        self.rate = rate
        self.frame = frame + count
        if self.origin is None:
            self.origin = frame
            self._clear_attempt(frame)
        self.elapsed = (self.frame - self.origin) / rate
        if self.mode == "free":
            self._free(reading, count, gate)
            if self.config["duration"] and self.elapsed >= self.config["duration"]:
                self.finish(True)
            return
        if self.mode == "timed":
            if not playing:
                if self.round_origin is not None:
                    self.finish(False, "The transport stopped; completed notes were kept")
                return
            if abs(bpm - self.bpm) > .01:
                if self.round_origin is not None and not self.awaiting_tempo:
                    self.finish(False, "The engine tempo changed outside this practice session")
                return
            if self.round_origin is None:
                beat_frames = rate * 60 / self.bpm
                until_beat = (-timeline) % beat_frames
                self.round_origin = frame + until_beat + beat_frames * 4
                self.awaiting_tempo = False
                self._clear_attempt(self.round_origin)
            self.count_in = max(0, math.ceil((self.round_origin - self.frame) / (rate * 60 / self.bpm)))
            if self.frame < self.round_origin:
                return
        target = self.target()
        if not target:
            return
        for event in reading.get("events", []):
            if event["kind"] == "attack" and event["frame"] >= self.entered:
                self.pending_attack = event
                self.attempt_key = ("attack", event["id"])
                self.attacks += 1
            elif event["kind"] == "note" and event["frame"] >= self.entered - rate * .08:
                self.new_note = event
                if self.pending_attack is None or self.graded_key == self.attempt_key:
                    self.pending_attack = None
                    self.attempt_key = ("note", event["id"])
        signal = reading.get("rms", 0) >= gate
        valid = reading.get("valid") and reading.get("noteActive") and not reading.get("clipped")
        if valid:
            self.active_frames += count
        elif signal:
            self.slot_uncertain = True
        if not valid:
            self.stable_since = self.wrong_since = None
        if valid and self.attempt_key and self.graded_key != self.attempt_key:
            observed = reading["midiFloat"]
            matches = any(abs(observed - midi) * 100 <= self.config["toleranceCents"] for midi in target["accepts"])
            if target["pitchClass"]:
                matches = abs((observed - target["midi"] + 6) % 12 - 6) * 100 <= self.config["toleranceCents"]
            # Reattacks need time for the new window to replace the preceding note.
            anchor = self.pending_attack["frame"] if self.pending_attack else self.new_note["frame"]
            settled = self.frame - anchor >= rate * max(.025, reading.get("windowMs", 40) / 2000)
            if matches and settled:
                self.wrong_since = None
                if self.stable_since is None:
                    self.stable_since = frame
                if self.frame - self.stable_since >= rate * .020:
                    self._hit(reading, target, self.frame)
            elif not matches:
                self.stable_since = None
                if self.wrong_since is None:
                    self.wrong_since = frame
                if settled and self.frame - self.wrong_since >= rate * .060:
                    self.graded_key = self.attempt_key
                    self.wrong += 1; self.round_wrong += 1; self.streak = 0
                    key = str(target["midi"])
                    self.by_note.setdefault(key, {"correct": 0, "wrong": 0, "missed": 0})["wrong"] += 1
                    nearest=min(target["accepts"],key=lambda midi:abs(observed-midi))
                    difference=observed-nearest;semitones=round(difference)
                    names=("C","C#","D","D#","E","F","F#","G","G#","A","A#","B")
                    def name(midi):return names[midi%12]+str(midi//12-1)
                    if not target["pitchClass"] and semitones and semitones%12==0 and abs(difference-semitones)*100<=self.config["toleranceCents"]:
                        octaves=abs(semitones)//12
                        feedback=f"Right note name, {octaves} octave{'s' if octaves!=1 else ''} too {'high' if difference>0 else 'low'}. Aim for {name(nearest)}."
                    elif abs(difference)<.5:feedback=f"A little {'sharp' if difference>0 else 'flat'} ({abs(difference)*100:.0f} cents). Settle on {name(nearest)}."
                    else:
                        guide="Use Hint to reveal the target." if self.config["family"]=="recall" else "Play the bright note marked by the arrow."
                        feedback=f"Heard {name(round(observed))}; aim for {target['note']}. {guide}"
                    self._feedback(feedback,"retry")
        if not self.active or self.mode != "timed" or self.round_origin is None:
            return
        spacing = rate * 60 / self.bpm / self.config["notesPerBeat"]
        window = min(rate * .12, spacing * .30)
        grace = rate * (reading.get("windowMs", 50) / 1000 + .025)
        if self.frame > self._expected() + window + grace:
            if self.slot_uncertain:
                self.ungraded += 1; self.round_ungraded += 1
                self._feedback("Unclear input — this target wasn't graded", "neutral")
            else:
                self.missed += 1; self.round_missed += 1; self.streak = 0
                self.by_note.setdefault(str(target["midi"]), {"correct": 0, "wrong": 0, "missed": 0})["missed"] += 1
                self._feedback("Target passed — keep going", "miss")
            self._advance(self.frame)

    def _hit(self, reading, target, frame):
        event = self.pending_attack or self.new_note
        if self.mode == "timed":
            spacing = self.rate * 60 / self.bpm / self.config["notesPerBeat"]
            window = min(self.rate * .12, spacing * .30)
            at = event.get("correctedFrame", event["frame"])
            if abs(at - self._expected()) > window:
                error=(at-self._expected())*1000/self.rate
                message=f"Correct pitch, but {'late' if error>0 else 'early'} by {abs(error):.0f} ms. Follow the pulse."
                if self.feedback!=message:self._feedback(message,"timing")
                return
            if self.pending_attack:
                self.timing.append((at - self._expected()) * 1000 / self.rate)
        self.correct += 1; self.round_correct += 1; self.streak += 1
        self.best_streak = max(self.best_streak, self.streak)
        self.last_accepted_midi = reading["midi"]
        self.by_note.setdefault(str(reading["midi"]), {"correct": 0, "wrong": 0, "missed": 0})["correct"] += 1
        self.responses.append(max(0, (event["frame"] - self.entered) * 1000 / self.rate))
        self.last_hit_frame = frame
        self._feedback("Good pitch" if not self.pending_attack else "Good note", "hit")
        self._advance(frame)

    def _free(self, reading, count, gate):
        if reading.get("valid") and reading.get("rms", 0) >= gate:
            self.active_frames += count
        for event in reading.get("events", []):
            if event["kind"] == "attack":
                self.attacks += 1
        self.feedback = "Explore freely — no wrong-note grading"
        self.feedback_kind = "neutral"

    def tick(self):
        if self.active and time.monotonic() - self.last_wall > 1.5:
            self.finish(False, "The input paused; completed notes were kept")
        if self.active and self.config["duration"] and self.elapsed >= self.config["duration"]:
            self.finish(True, "Time goal reached")

    def finish(self, completed, reason=""):
        if not self.active:
            return
        self.active = False; self.revision += 1
        self.result = {"id": self.id, "profile": self.profile, "type": "practice", "created": self.started,
                       "family": self.config["family"], "mode": self.mode, "title": self.plan["title"],
                       "settings": self.config, "comparisonKey": self.plan["id"], "completed": completed,
                       "reason": reason, "simulated": self.simulated, "seconds": round(self.elapsed, 2),
                       "activeSeconds": round(self.active_frames / self.rate, 2), "correct": self.correct,
                       "wrong": self.wrong, "missed": self.missed, "ungraded": self.ungraded, "attacks": self.attacks,
                       "attemptAccuracy": round(self.correct * 100 / (self.correct + self.wrong), 1) if self.correct + self.wrong else None,
                       "targetCompletion": round(self.correct * 100 / (self.correct + self.missed), 1) if self.correct + self.missed else None,
                       "bestStreak": self.best_streak, "cleanBpm": self.clean_bpm, "endingBpm": self.bpm,
                       "responseMs": round(statistics.median(self.responses), 1) if self.responses else None,
                       "timingBiasMs": round(statistics.median(self.timing), 1) if self.timing else None,
                       "timingSpreadMs": round(statistics.pstdev(self.timing), 1) if len(self.timing) > 1 else None,
                       "byNote": self.by_note, "hints": self.hints, "positionVerification": "pitch-only"}
        if "guided" in self.plan:self.result["guided"]=dict(self.plan["guided"])
        self._feedback("Session complete" if completed else reason or "Session stopped", "complete" if completed else "neutral")

    def state(self, full=False):
        target = self.target()
        compact = {key: target[key] for key in ("index", "midi", "accepts", "note", "prompt", "position", "finger", "root")} if target else None
        value = {"id": self.id, "profile": self.profile, "frame": self.frame, "hints": self.hints, "active": self.active, "revision": self.revision, "family": self.config["family"], "mode": self.mode,
                 "title": self.plan["title"], "index": self.index, "steps": len(self.plan["steps"]), "round": self.round,
                 "rounds": self.config["rounds"], "bpm": self.bpm, "awaitingTempo": self.awaiting_tempo,
                 "elapsed": round(self.elapsed, 2), "duration": self.config["duration"], "countIn": self.count_in,
                 "correct": self.correct, "wrong": self.wrong, "missed": self.missed, "ungraded": self.ungraded,
                 "streak": self.streak, "target": compact, "feedback": self.feedback, "feedbackKind": self.feedback_kind,
                 "feedbackId": self.feedback_id, "positionVerification": "pitch-only", "simulated": self.simulated}
        value["visualQuarter"]=(self.frame-self.round_origin)/self.rate*self.bpm/60 if self.mode=="timed" and self.round_origin is not None else None
        if full:
            value.update(plan=self.plan, result=self.result)
        elif self.result:
            value["result"] = {key: self.result[key] for key in ("completed", "reason", "seconds", "correct", "wrong", "missed", "ungraded", "hints", "cleanBpm", "simulated")}
        return value


def record(progress, result, namespace="practice"):
    if result["simulated"]:
        return
    history = progress.setdefault(namespace + "Sessions", [])
    if any(item["id"] == result["id"] for item in history):
        return
    history.append(result)
    progress[namespace + "Sessions"] = history[-300:]
    totals = progress.setdefault(namespace + "Totals", {"sessions": 0, "completed": 0, "seconds": 0, "activeSeconds": 0,
        "correct": 0, "wrong": 0, "missed": 0, "ungraded": 0, "attacks": 0, "bestStreak": 0,
        "byFamily": {}, "byMode": {}, "byKey": {}, "byNote": {}, "bySetup": {}})
    totals["sessions"] += 1; totals["completed"] += int(result["completed"])
    for key in ("seconds", "activeSeconds", "correct", "wrong", "missed", "ungraded", "attacks"):
        totals[key] += result[key]
    totals["bestStreak"] = max(totals["bestStreak"], result["bestStreak"])
    for field, key in (("byFamily", result["family"]), ("byMode", result["mode"]), ("byKey", str(result["settings"]["root"])), ("bySetup", result["comparisonKey"])):
        bucket = totals[field].setdefault(key, {"sessions": 0, "correct": 0, "wrong": 0, "missed": 0, "ungraded": 0, "seconds": 0, "cleanBpm": 0, "lastUsed": 0})
        bucket["sessions"] += 1
        for item in ("correct", "wrong", "missed", "ungraded", "seconds"):
            bucket[item] += result[item]
        bucket["cleanBpm"] = max(bucket["cleanBpm"], result["cleanBpm"])
        bucket["lastUsed"] = result["created"]
    if len(totals["bySetup"]) > 256:
        oldest = min(totals["bySetup"], key=lambda key: totals["bySetup"][key]["lastUsed"])
        del totals["bySetup"][oldest] # Lifetime/family/mode/key/note totals remain.
    for midi, values in result["byNote"].items():
        bucket = totals["byNote"].setdefault(midi, {"correct": 0, "wrong": 0, "missed": 0})
        for key in bucket:
            bucket[key] += values[key]
