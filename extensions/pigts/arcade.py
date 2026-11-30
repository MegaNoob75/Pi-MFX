"""Arcade rules built on the core musical scoring state machine."""
import hashlib
import importlib.util
import json
import math
import random
import time
from pathlib import Path


def component(name):
    spec = importlib.util.spec_from_file_location("arcade_" + name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


music = component("music")
practice = component("practice")
harmony = component("harmony")
rhythm = component("rhythm")
repertoire = component("repertoire")
score_import = component("score_import")
listening = component("listening")
LISTENING_GAMES={"echoQuest":"echo","intervalDetective":"interval","missingNoteDetective":"missing","chordToneJourney":"chordTones"}
REPERTOIRE_GAMES={"riffHighway","passageChallenge"}
GAMES = {
    "echoQuest":("Echo Quest","Listen to an original phrase, then return it on your guitar. Revealed answers are assisted."),
    "intervalDetective":("Interval Detective","Identify the heard interval, then find its destination pitch on your guitar."),
    "missingNoteDetective":("Missing Note Detective","Hear a phrase twice, with a silent gap in the second version. Supply the missing pitch."),
    "chordToneJourney":("Chord-Tone Journey","Travel through four chords, landing on their highlighted chord tones. Aim for one clear note each beat."),
    "riffHighway":("Riff Highway","Perform your selected repertoire passage on the engine clock. Set track, tuning and passage on Repertoire first."),
    "passageChallenge":("Passage Challenge","Build a bridge through your chosen repertoire passage. Each pitch clears a gate; configure the passage on Repertoire first."),
    "noteHunt": ("Note Hunt", "Light up a constellation by finding each named note. Any octave is accepted."),
    "scaleRunner": ("Scale Runner", "Ride the scale highway. Play each pitch on the engine beat after the count-in."),
    "intervalJump": ("Interval Jump", "Jump between floating islands by connecting the root and the named interval."),
    "bendPilot": ("Bend Pilot", "Launch from the base pitch, then bend smoothly into the flight gate and hold it."),
    "memoryTrail": ("Memory Trail", "Watch and hear a growing melody, then replay it with the answer markers hidden."),
    "chordSwitch": ("Chord Switch", "Build each voicing or strum its expected pitch classes, then switch to the next chord."),
    "chordBuilder": ("Chord Builder", "Stack the chord tones one note at a time. Complete the tower with clean pitches."),
    "stringHopper": ("String Hopper", "Leap through a string-skipping pitch path. Physical string use is guided."),
    "vibratoWave": ("Vibrato Wave", "Centre the pitch and ride three controlled vibrato cycles through the band."),
    "harmonyBridge": ("Harmony Bridge", "Connect nearby voices through ii–V–I. Clear the bridge one pitch at a time."),
    "arpeggioWeaver": ("Arpeggio Weaver", "Weave a P–i–m–a arpeggio through the strings. Finger identity is self-assessed."),
    "rhythmDefender":("Rhythm Defender","Defend the beat: attack the marked cells and keep the rests quiet."),
    "ghostBeat":("Ghost Beat","Hold the pulse through engine-scheduled silent bars."),
    "accentQuest":("Accent Quest","Establish your normal level, then clear gold gates with stronger attacks."),
    "grooveBuilder":("Groove Builder","Build a groove from attacks, chucks and rests with the selected engine accompaniment."),
}
RHYTHM_GAMES={"rhythmDefender":"rests","ghostBeat":"gap","accentQuest":"accents","grooveBuilder":"groove"}
HARMONY_GAMES={"chordSwitch":"chordChanges","chordBuilder":"buildChord","stringHopper":"stringSkipping",
               "vibratoWave":"vibrato","harmonyBridge":"voiceLeading","arpeggioWeaver":"fingerArpeggio"}
DIFFICULTIES = {"explorer": {"seconds": 7, "cents": 50, "hold": .20, "length": 3},
                "challenger": {"seconds": 4.5, "cents": 35, "hold": .30, "length": 4},
                "expert": {"seconds": 3, "cents": 25, "hold": .40, "length": 5}}
DEFAULTS = {"game": "noteHunt", "difficulty": "explorer", "bend": 1,
            "quality": "balanced", "motion": "system", "sound": True, "verification":"notes","rhythmBpm":80,"rhythmAccompaniment":"bass"}


def settings(patch, previous=None):
    if not isinstance(patch, dict):
        raise ValueError("Choose arcade settings")
    value = {**DEFAULTS, **{key: item for key, item in (previous or {}).items() if key in DEFAULTS},
             **{key: item for key, item in patch.items() if key in DEFAULTS}}
    for key, choices in (("game", GAMES), ("difficulty", DIFFICULTIES), ("quality", ("full", "balanced", "minimal")),
                         ("motion", ("system", "reduced", "full")), ("verification", ("notes","strum")),("rhythmAccompaniment",("none","bass","drums","drumsBass","backing"))):
        if not isinstance(value[key], str) or value[key] not in choices:
            raise ValueError("Invalid arcade " + key)
    music.integer(value["bend"], 1, 2, "Bend semitones")
    music.integer(value["rhythmBpm"],30,240,"Rhythm BPM")
    if type(value["sound"]) is not bool:
        raise ValueError("Memory sound must be on or off")
    return value


def catalog():
    return {"games": [{"id": key, "name": value[0], "instructions": value[1]} for key, value in GAMES.items()],
            "difficulties": DIFFICULTIES, "defaults": DEFAULTS}


def plan(config, options, seed=0):
    options = settings(options)
    game, difficulty = options["game"], DIFFICULTIES[options["difficulty"]]
    if game in REPERTOIRE_GAMES:
        score=score_import.canonical(repertoire.original());ident=hashlib.sha256(json.dumps(score,sort_keys=True).encode()).hexdigest()[:24]
        study=repertoire.settings({"piece":ident,"track":"guitar","mode":"timed" if game=="riffHighway" else "wait","poly":"melody","strategy":"continuous"})
        lesson=repertoire.plan(score,ident,config,study);lesson["arcade"]=options
        lesson["settings"]["toleranceCents"]=difficulty["cents"]
        lesson["id"]=hashlib.sha256(json.dumps([4,lesson["id"],{k:options[k] for k in ("game","difficulty")}],sort_keys=True).encode()).hexdigest()[:20]
        return lesson
    if game in LISTENING_GAMES:
        opts=listening.settings({"family":LISTENING_GAMES[game],"bpm":options["rhythmBpm"],"difficulty":{"explorer":"beginner","challenger":"intermediate","expert":"advanced"}[options["difficulty"]],"length":difficulty["length"],"bars":4})
        lesson=listening.plan(config,opts,seed);lesson["arcade"]=options
        lesson["settings"]["toleranceCents"]=difficulty["cents"]
        lesson["id"]=hashlib.sha256(json.dumps([5,lesson["id"],{k:options[k] for k in ("game","difficulty")}],sort_keys=True).encode()).hexdigest()[:20]
        return lesson
    if game in RHYTHM_GAMES:
        study=rhythm.settings({"family":RHYTHM_GAMES[game],"bpm":options["rhythmBpm"],"bars":4,"division":1 if options["difficulty"]=="explorer" else 2 if options["difficulty"]=="challenger" else 4,
            "windowMs":120 if options["difficulty"]=="explorer" else 85 if options["difficulty"]=="challenger" else 55,
            "pattern":"funk" if game=="grooveBuilder" else "straight","accompaniment":"bass" if game=="ghostBeat" else options["rhythmAccompaniment"]})
        lesson=rhythm.plan(config,study,seed);lesson.update(title=GAMES[game][0],instructions=GAMES[game][1],arcade=options)
        lesson["id"]=hashlib.sha256(json.dumps({"rules":3,"study":lesson["id"],"game":game,"difficulty":options["difficulty"]},sort_keys=True).encode()).hexdigest()[:20]
        return lesson
    if game in HARMONY_GAMES:
        study=harmony.settings({"family":HARMONY_GAMES[game],"duration":0,"repeats":1,"verification":options["verification"] if game=="chordSwitch" else "notes",
            "timeout":8 if options["difficulty"]=="explorer" else 6 if options["difficulty"]=="challenger" else 4,
            "holdMs":int(difficulty["hold"]*1000),"vibratoWidth":45 if options["difficulty"]=="explorer" else 35 if options["difficulty"]=="challenger" else 25,"toleranceCents":difficulty["cents"]})
        lesson=harmony.plan(music.settings({"toleranceCents":difficulty["cents"]},config),study,seed)
        lesson.update(title=GAMES[game][0],instructions=GAMES[game][1],arcade=options)
        lesson["id"]=hashlib.sha256(json.dumps({"rules":2,"study":lesson["id"],"game":game,"difficulty":options["difficulty"]},sort_keys=True).encode()).hexdigest()[:20]
        return lesson
    family = {"noteHunt": "notes", "scaleRunner": "scale", "intervalJump": "intervals", "bendPilot": "positions", "memoryTrail": "recall"}[game]
    patch = {"family": family, "mode": "timed" if game == "scaleRunner" else "wait", "rounds": 1,
             "duration": 0, "click": game == "scaleRunner", "ladder": False, "targets": 12,
             "toleranceCents": difficulty["cents"], "direction": "up" if game == "memoryTrail" else config["direction"]}
    config = music.settings(patch, config)
    lesson = music.plan(config, seed)
    if game == "bendPilot":
        cells = [cell for cell in music.positions(config) if cell["fret"] >= 1 and len(set(cell["pitches"])) == 1
                 and cell["midi"] % 12 == config["root"]]
        if not cells:
            raise ValueError("Bend Pilot needs a fretted root note on a single-pitch course. Choose another root or fret range.")
        rng = random.Random(seed)
        rng.shuffle(cells)
        lesson["steps"] = []
        for index in range(8):
            cell = cells[index % len(cells)]
            midi = cell["midi"] + options["bend"]
            lesson["steps"].append({"index": index, "midi": midi, "accepts": [midi], "pitchClass": False,
                "note": music.note_name(midi), "prompt": f"Play {cell['note']}, then bend {options['bend'] * 100} cents to {music.note_name(midi)}",
                "position": {"string": cell["string"], "fret": cell["fret"]}, "finger": None,
                "root": config["root"], "bendBase": cell["midi"]})
    elif game == "memoryTrail":
        source = lesson["steps"][:8]
        rng = random.Random(seed)
        phrase = [dict(rng.choice(source)) for _ in range(difficulty["length"] + 2)]
        steps = []
        for level in range(3):
            for offset, target in enumerate(phrase[:difficulty["length"] + level]):
                steps.append({**target, "index": len(steps), "memoryLevel": level + 1, "memoryOffset": offset})
        lesson["steps"] = steps
    lesson["title"] = GAMES[game][0]
    lesson["instructions"] = GAMES[game][1]
    meaningful = {"rules": 1, "music": music.signature(config), "game": game,
                  "difficulty": options["difficulty"], "bend": options["bend"] if game == "bendPilot" else None}
    lesson["id"] = hashlib.sha256(json.dumps(meaningful, sort_keys=True).encode()).hexdigest()[:20]
    lesson["arcade"] = options
    return lesson


def award_hit(session):
    if session.correct>session.scored_hits:
        session.combo+=1; session.best_combo=max(session.best_combo,session.combo); session.scored_hits=session.correct
        session.score+=100*min(4,1+(session.combo-1)//5)


def decorate_result(session):
    expected=session.plan.get("expectedLandings",session.result.get("targetCount",len(session.plan["steps"]))); options=getattr(session,"arcade_options",None) or session.options
    coverage=(session.correct+session.missed)/expected
    accuracy=session.correct/max(1,session.correct+session.wrong+session.missed)
    eligible=session.result["completed"] and not session.result.get("choiceWrong",0) and not session.hints and not session.simulated and coverage>=.75
    if session.game=="accentQuest":
        expected_accents=sum(step["accent"] for step in session.plan["steps"])
        graded=session.result["accentHits"]+session.result["accentMisses"]
        accent_accuracy=session.result["accentHits"]/max(1,graded)
        accuracy=min(accuracy,accent_accuracy)
        eligible=eligible and graded>=expected_accents*.75 and accent_accuracy>=.6
    medal="gold" if eligible and accuracy>=.95 else "silver" if eligible and accuracy>=.8 else "bronze" if eligible and accuracy>=.6 else None
    session.result.update(type="arcade",game=session.game,difficulty=options["difficulty"],score=session.score,bestCombo=session.best_combo,
        medal=medal,eligible=eligible,rules=5 if session.game in LISTENING_GAMES else 4 if session.game in REPERTOIRE_GAMES else 3 if session.game in RHYTHM_GAMES else 2 if session.game in HARMONY_GAMES else 1,arcadeSettings=options,targetCount=expected)


class Session(practice.Session):
    def __init__(self, lesson, profile, simulated, detector_config):
        super().__init__(lesson, profile, simulated, detector_config)
        self.options = lesson["arcade"]
        self.game = self.options["game"]
        self.rules = DIFFICULTIES[self.options["difficulty"]]
        self.score = self.combo = self.best_combo = self.scored_hits = 0
        self.deadline = None
        self.memory_end = None
        self.memory_start = None
        self.memory_serial = 0
        self.bend_stage = "base"
        self.base_since = self.bend_since = None
        self.bend_last = None
        self.bend_travel = 0
        self.bend_error = None

    def _feedback(self, message, kind):
        if kind in ("retry", "miss"):
            self.combo = 0
        super()._feedback(message, kind)

    def _advance(self, frame):
        award_hit(self)
        previous = self.target()
        super()._advance(frame)
        self.deadline = None
        self.bend_stage = "base"
        self.base_since = self.bend_since = self.bend_last = None
        self.bend_travel = 0
        if self.active and self.game == "memoryTrail" and self.target()["memoryLevel"] != previous["memoryLevel"]:
            self.begin_preview(frame)

    def begin_preview(self, frame):
        self.memory_start = frame
        level = self.target()["memoryLevel"]
        count = sum(step["memoryLevel"] == level for step in self.plan["steps"])
        self.memory_end = frame + (count * .7 + 1.2) * self.rate
        self.memory_serial += 1
        self.deadline = None
        self._clear_attempt(self.memory_end)
        self.revision += 1
        self._feedback("Watch the trail, then play it from memory", "ready")

    def feed(self, reading, frame, count, rate, timeline, bpm, playing, gate):
        if not self.active:
            return
        self.last_wall = time.monotonic()
        self.rate, self.frame = rate, frame + count
        if self.origin is None:
            self.origin = frame
            self._clear_attempt(frame)
            if self.game == "memoryTrail":
                self.begin_preview(frame)
        self.elapsed = (self.frame - self.origin) / rate
        if self.game == "memoryTrail" and self.memory_end is not None:
            if self.frame < self.memory_end:
                return
            self.memory_end = None
            self._clear_attempt(frame)
            self._feedback("Your turn — follow the trail from memory", "ready")
        if self.game == "bendPilot":
            self.feed_bend(reading, frame, count, gate)
        else:
            super().feed(reading, frame, count, rate, timeline, bpm, playing, gate)
        if not self.active or self.mode == "timed" or self.memory_end is not None:
            return
        if self.deadline is None:
            self.deadline = self.frame + self.rules["seconds"] * rate
        signal = reading.get("rms", 0) >= gate
        if signal and (not reading.get("valid") or not reading.get("noteActive") or reading.get("clipped")):
            self.slot_uncertain = True
        if self.frame >= self.deadline:
            if self.slot_uncertain:
                self.ungraded += 1
                self._feedback("Unclear input — neutral gate, combo kept", "neutral")
            else:
                self.missed += 1
                self.streak = 0
                self.by_note.setdefault(str(self.target()["midi"]), {"correct": 0, "wrong": 0, "missed": 0})["missed"] += 1
                self._feedback("Gate passed — try the next one", "miss")
            self._advance(self.frame)

    def feed_bend(self, reading, frame, count, gate):
        target = self.target()
        valid = reading.get("valid") and reading.get("noteActive") and not reading.get("clipped")
        self.bend_error = (reading["midiFloat"] - target["midi"]) * 100 if valid else None
        if not valid:
            self.bend_stage = "base"
            self.base_since = self.bend_since = self.bend_last = None
            self.bend_travel = 0
            return
        self.active_frames += count
        observed = reading["midiFloat"]
        for event in reading.get("events", []):
            if event["kind"] == "attack":
                self.attacks += 1
                if self.bend_stage == "bend":
                    self.bend_stage = "base"
                    self.base_since = self.bend_since = self.bend_last = None
                    self.bend_travel = 0
                    self._feedback("One continuous bend — start from the base again", "neutral")
        if self.bend_stage == "base":
            if abs(observed - target["bendBase"]) * 100 <= self.rules["cents"]:
                if self.base_since is None:
                    self.base_since = frame
                if self.frame - self.base_since >= self.rate * .10:
                    self.bend_stage = "bend"
                    self.bend_last = observed
                    self._feedback("Base locked — bend up into the gate", "ready")
            else:
                self.base_since = None
            return
        if self.bend_last is not None:
            delta = observed - self.bend_last
            if abs(delta) > .65:
                self.bend_stage = "base"
                self.base_since = self.bend_since = self.bend_last = None
                self.bend_travel = 0
                self._feedback("Pitch jumped — restart with a smooth bend", "neutral")
                return
            self.bend_travel += max(0, delta)
        self.bend_last = observed
        if abs(self.bend_error) <= self.rules["cents"] and self.bend_travel >= self.options["bend"] * .5:
            if self.bend_since is None:
                self.bend_since = frame
            if self.frame - self.bend_since >= self.rate * self.rules["hold"]:
                self.correct += 1
                self.streak += 1
                self.best_streak = max(self.best_streak, self.streak)
                self.by_note.setdefault(str(target["midi"]), {"correct": 0, "wrong": 0, "missed": 0})["correct"] += 1
                self._feedback("Flight gate cleared", "hit")
                self._advance(self.frame)
        else:
            self.bend_since = None

    def finish(self, completed, reason=""):
        if not self.active:
            return
        super().finish(completed, reason)
        decorate_result(self)

    def state(self, full=False):
        value = super().state(full)
        target = self.target()
        preview = self.game == "memoryTrail" and self.memory_end is not None and self.active
        memory = None
        if self.game == "memoryTrail" and target:
            phrase = [step for step in self.plan["steps"] if step["memoryLevel"] == target["memoryLevel"]]
            offset = max(0, int((self.frame - (self.memory_start if self.memory_start is not None else self.frame)) / self.rate / .7)) if preview else -1
            memory = {"preview": preview, "serial": self.memory_serial, "level": target["memoryLevel"],
                      "elapsed": max(0, (self.frame - self.memory_start) / self.rate) if preview else 0,
                      "length": len(phrase), "answered": target["memoryOffset"], "offset": offset, "notes": [step["midi"] for step in phrase] if preview else [],
                      "position": phrase[offset]["position"] if preview and offset < len(phrase) else None}
        value.update(kind="arcade", arcade={"game": self.game, "difficulty": self.options["difficulty"],
            "score": self.score, "combo": self.combo, "bestCombo": self.best_combo,
            "remaining": max(0, (self.deadline - self.frame) / self.rate) if self.deadline else self.rules["seconds"],
            "limit": self.rules["seconds"], "memory": memory, "bendStage": self.bend_stage,
            "bendBase": target.get("bendBase") if target else None, "bendCents": self.bend_error,
            "bendHold": min(1, (self.frame - self.bend_since) / self.rate / self.rules["hold"]) if self.bend_since is not None else 0})
        if self.result:
            value["result"].update({key: self.result[key] for key in ("score", "medal", "eligible", "bestCombo", "game", "difficulty")})
        return value


class HarmonyGame(harmony.Session):
    def __init__(self,lesson,profile,simulated,detector_config):
        super().__init__(lesson,profile,simulated,detector_config)
        self.arcade_options=lesson["arcade"]; self.game=self.arcade_options["game"]
        self.score=self.combo=self.best_combo=self.scored_hits=0

    def _feedback(self,message,kind):
        if kind in ("retry","miss"): self.combo=0
        super()._feedback(message,kind)

    def _advance(self,frame):
        award_hit(self)
        super()._advance(frame)

    def finish(self,completed,reason=""):
        if not self.active: return
        super().finish(completed,reason); decorate_result(self)

    def state(self,full=False):
        value=super().state(full)
        value.update(kind="arcade",arcade={"game":self.game,"difficulty":self.arcade_options["difficulty"],"score":self.score,"combo":self.combo,"bestCombo":self.best_combo,
            "remaining":max(0,(self.deadline-self.frame)/self.rate) if self.deadline else self.options["timeout"],"limit":self.options["timeout"],"memory":None,
            "bendStage":self.stage,"bendBase":self.target().get("base") if self.target() else None,"bendCents":self.cents,"bendHold":self.hold})
        if self.result: value["result"].update({k:self.result[k] for k in ("score","medal","eligible","bestCombo","game","difficulty")})
        return value


def session_class(lesson):
    if "listening" in lesson:return ListeningJamGame if lesson["listening"]["options"]["family"] in listening.JAMS else ListeningEarGame
    if "repertoire" in lesson:return RepertoireTimedGame if "rhythm" in lesson else RepertoireWaitGame
    return RhythmGame if "rhythm" in lesson else HarmonyGame if "harmony" in lesson else Session


class RhythmGame(rhythm.Session):
    def __init__(self,lesson,profile,simulated,detector_config):
        super().__init__(lesson,profile,simulated,detector_config)
        self.arcade_options=lesson["arcade"];self.game=self.arcade_options["game"];self.score=self.combo=self.best_combo=self.scored_hits=0
        self.require_accents=self.game=="accentQuest"
    def _feedback(self,message,kind):
        if kind in ("retry","miss"):self.combo=0
        super()._feedback(message,kind)
    def close_slot(self,index):
        super().close_slot(index);award_hit(self)
    def finish(self,completed,reason=""):
        if not self.active:return
        super().finish(completed,reason);decorate_result(self)
    def state(self,full=False):
        value=super().state(full);value.update(kind="arcade",arcade={"game":self.game,"difficulty":self.arcade_options["difficulty"],"score":self.score,"combo":self.combo,"bestCombo":self.best_combo,"remaining":0,"limit":1,"memory":None})
        if self.result:value["result"].update({k:self.result[k] for k in ("score","medal","eligible","bestCombo","game","difficulty")})
        return value


def record(progress, result):
    if result["simulated"]:
        return
    existing = progress.get("arcadeSessions", [])
    if any(item["id"] == result["id"] for item in existing):
        return
    practice.record(progress, result, namespace="arcade")
    totals = progress["arcadeTotals"]
    totals["points"] = totals.get("points", 0) + result["score"]
    totals["bestCombo"] = max(totals.get("bestCombo", 0), result["bestCombo"])
    bucket = totals.setdefault("byGame", {}).setdefault(result["game"], {"runs": 0, "points": 0, "correct": 0,
        "wrong": 0, "missed": 0, "ungraded": 0, "bestCombo": 0})
    bucket["runs"] += 1
    for field in ("score", "correct", "wrong", "missed", "ungraded"):
        bucket["points" if field == "score" else field] += result[field]
    bucket["bestCombo"] = max(bucket["bestCombo"], result["bestCombo"])
    if "rhythmSettings" in result:
        for field in ("extraAttacks","restErrors","accentHits","accentMisses","accentUngraded","lengthHits","lengthMisses"):bucket[field]=bucket.get(field,0)+result[field]
    medals = totals.setdefault("medals", {"gold": 0, "silver": 0, "bronze": 0})
    if result["medal"]:
        medals[result["medal"]] += 1
    if result["eligible"]:
        bests = progress.setdefault("arcadeBests", {})
        key = result["comparisonKey"]
        previous = bests.get(key)
        if not previous or result["score"] > previous["score"]:
            bests[key] = {field: result[field] for field in ("id", "game", "difficulty", "score", "medal", "bestCombo", "created", "settings")}
        if len(bests) > 256:
            del bests[min(bests, key=lambda item: bests[item]["created"])]


class RepertoireGame:
    def __init__(self,*args,**kwargs):
        super().__init__(*args,**kwargs)
        self.arcade_options=self.plan["arcade"];self.game=self.arcade_options["game"]
        self.score=self.combo=self.best_combo=self.scored_hits=0
    def _feedback(self,message,kind):
        if kind in ("retry","miss"):self.combo=0
        super()._feedback(message,kind)
    def _feedback(self,message,kind):
        if kind in ("retry","miss"):self.combo=0
        super()._feedback(message,kind)
    def finish(self,completed,reason=""):
        if not self.active:return
        super().finish(completed,reason);decorate_result(self)
    def state(self,full=False):
        value=super().state(full);value.update(kind="arcade",arcade={"game":self.game,"difficulty":self.arcade_options["difficulty"],"score":self.score,"combo":self.combo,"bestCombo":self.best_combo,"remaining":0,"limit":1,"memory":None})
        if self.result:value["result"].update({k:self.result[k] for k in ("score","medal","eligible","bestCombo","game","difficulty")})
        return value


class RepertoireWaitGame(RepertoireGame,repertoire.Wait):
    def _advance(self,frame):award_hit(self);super()._advance(frame)


class RepertoireTimedGame(RepertoireGame,repertoire.Timed):
    def close_slot(self,index):super().close_slot(index);award_hit(self)


class ListeningGame(RepertoireGame):
    def _feedback(self,message,kind):
        if kind=="hit":award_hit(self)
        super()._feedback(message,kind)


class ListeningEarGame(ListeningGame,listening.Ear):
    pass


class ListeningJamGame(ListeningGame,listening.Jam):
    def __init__(self,*args,**kwargs):super().__init__(*args,**kwargs);self.used_quarters=set();self.last_hit_quarter=None
    def _feedback(self,message,kind):
        if kind=="hit":
            q=self.graded_quarter
            if self.last_hit_quarter is not None and any(beat not in self.used_quarters for beat in range(self.last_hit_quarter+1,q)):self.combo=0
            self.last_hit_quarter=q
        super()._feedback(message,kind)
    def feed(self,reading,frame,count,rate,timeline,bpm,playing,gate,meter=0):
        # Gate corrected attack quarters, not delivery/animation frames.
        if self.ready:
            events=[]
            for event in reading.get("events",[]):
                if event["kind"]!="attack":events.append(event);continue
                q=math.floor((event.get("correctedFrame",event["frame"])-self.clock_origin)/(rate*60/self.config["bpm"]))
                if 0<=q<self.plan["listening"]["options"]["bars"]*4 and q not in self.used_quarters:self.used_quarters.add(q);events.append(event)
            reading={**reading,"events":events}
        super().feed(reading,frame,count,rate,timeline,bpm,playing,gate,meter)
    def finish(self,completed,reason=""):
        if not self.active:return
        # decorate_result reads the expected journey landings before awarding a medal.
        self.plan["expectedLandings"]=self.plan["listening"]["options"]["bars"]*4
        if completed:self.missed+=max(0,self.plan["expectedLandings"]-self.correct-self.wrong-self.ungraded-int(self.pending is not None))
        super().finish(completed,reason)
