"""Instrument-independent fretboard theory and deterministic core lesson generation."""
import hashlib
import json
import math
import random

NAMES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
INTERVALS = ("root", "minor 2nd", "major 2nd", "minor 3rd", "major 3rd", "4th", "tritone", "5th", "minor 6th", "major 6th", "minor 7th", "major 7th")
SCALES = {
    "major": ("Major / Ionian", [0, 2, 4, 5, 7, 9, 11]),
    "dorian": ("Dorian", [0, 2, 3, 5, 7, 9, 10]),
    "phrygian": ("Phrygian", [0, 1, 3, 5, 7, 8, 10]),
    "lydian": ("Lydian", [0, 2, 4, 6, 7, 9, 11]),
    "mixolydian": ("Mixolydian", [0, 2, 4, 5, 7, 9, 10]),
    "minor": ("Natural minor / Aeolian", [0, 2, 3, 5, 7, 8, 10]),
    "locrian": ("Locrian", [0, 1, 3, 5, 6, 8, 10]),
    "harmonicMinor": ("Harmonic minor", [0, 2, 3, 5, 7, 8, 11]),
    "melodicMinor": ("Melodic minor (jazz ascending form)", [0, 2, 3, 5, 7, 9, 11]),
    "majorPentatonic": ("Major pentatonic", [0, 2, 4, 7, 9]),
    "minorPentatonic": ("Minor pentatonic", [0, 3, 5, 7, 10]),
    "blues": ("Minor blues", [0, 3, 5, 6, 7, 10]),
    "majorBlues": ("Major blues", [0, 2, 3, 4, 7, 9]),
    "wholeTone": ("Whole tone", [0, 2, 4, 6, 8, 10]),
    "diminishedHW": ("Diminished half–whole", [0, 1, 3, 4, 6, 7, 9, 10]),
    "diminishedWH": ("Diminished whole–half", [0, 2, 3, 5, 6, 8, 9, 11]),
    "chromatic": ("Chromatic", list(range(12))),
}
for _source in ("harmonicMinor", "melodicMinor"):
    _name, _offsets = SCALES[_source]
    for _mode in range(1, len(_offsets)):
        SCALES[f"{_source}Mode{_mode + 1}"] = (
            f"{_name} · mode {_mode + 1}", sorted((offset - _offsets[_mode]) % 12 for offset in _offsets))
FAMILIES = {
    "notes": ("Note finder", "Read and find the prompted note anywhere in the selected range. Octaves are accepted; physical locations are not graded."),
    "positions": ("Note locations", "Visit suggested locations of one note. Repeat attacks are required; only the sounding pitch can be verified."),
    "roots": ("Root awareness", "Find roots inside the displayed scale pattern."),
    "octaves": ("Octave connections", "Connect a root to its octave and back."),
    "threeNps": ("3NPS · three notes per string", "Play all three notes on each suggested string in order. Select a seven-note scale and one position. Finger and physical string choice are guided; sounding pitch is verified."),
    "scale": ("Scale run", "Follow the scale in your selected direction and fret range."),
    "sequence": ("Scale sequences", "Practice thirds or groups of three/four to break out of straight scale runs."),
    "intervals": ("Interval jumps", "Return to the root between interval jumps. The interval name explains what to play next."),
    "chromatic": ("Chromatic coordination", "Play the numbered frets in order across the selected strings. Finger use is guided, not physically verified."),
    "spider": ("Spider coordination", "Follow an alternating-string finger pattern. Focus on clean, separate notes."),
    "formula": ("Theory → guitar", "Build the displayed interval formula one note at a time. This is an arpeggiated theory exercise, not chord detection."),
    "transfer": ("Key transfer", "Move a short scale phrase through three keys. Watch for the new root prompt."),
    "recall": ("Pattern recall", "Preview a pattern, then play it with note labels and target markers hidden. Hints remain available."),
}
DEFAULTS = {"courses": [[40], [45], [50], [55], [59], [64]], "instrumentLabel": "6-string guitar",
            "tuningLabel": "Standard", "frets": 24, "capo": 0, "fromFret": 0, "toFret": 12,
            "strings": [], "root": 0, "scale": "major", "customFormula": [0, 2, 4, 5, 7, 9, 11],
            "labels": "notes", "handedness": "right", "family": "notes", "direction": "both", "scalePosition": "", "connectPosition":False,
            "pattern": "thirds", "octaves": 1, "interval": 7, "permutation": "1234", "formula": "majorTriad",
            "mode": "wait", "bpm": 80, "notesPerBeat": 1, "rounds": 2, "targets": 12,
            "duration": 120, "toleranceCents": 35, "click": True, "ladder": False,
            "ladderStep": 5, "maximumBpm": 180, "customScales": [], "customTunings": []}


def integer(value, lower, upper, label):
    if type(value) is not int or not lower <= value <= upper:
        raise ValueError(f"{label} must be a whole number from {lower} to {upper}")
    return value


def formula(value):
    if not isinstance(value, list) or not 1 <= len(value) <= 12 or any(type(item) is not int or not 0 <= item <= 11 for item in value):
        raise ValueError("Use semitone offsets from 0 to 11, starting with 0")
    if value[0] != 0 or value != sorted(set(value)):
        raise ValueError("Scale offsets must start with 0, increase, and contain no duplicates")
    return list(value)


def courses(value):
    if not isinstance(value, list) or not 1 <= len(value) <= 12:
        raise ValueError("Choose 1–12 strings or string courses")
    result = []
    for course in value:
        if not isinstance(course, list) or not 1 <= len(course) <= 2:
            raise ValueError("Each course needs one or two open-string pitches")
        result.append([integer(note, 0, 108, "Open-string MIDI pitch") for note in course])
    return result


def settings(patch, previous=None):
    if not isinstance(patch, dict):
        raise ValueError("Choose a practice configuration")
    result = json.loads(json.dumps(DEFAULTS))
    if previous:
        result.update({key: value for key, value in previous.items() if key in result})
    result.update({key: value for key, value in patch.items() if key in result})
    result["courses"] = courses(result["courses"])
    if not isinstance(result["scalePosition"],str) or (result["scalePosition"] and (not result["scalePosition"].isdigit() or int(result["scalePosition"])>36)):
        raise ValueError("Choose a scale position")
    if previous and any(result[k]!=previous.get(k) for k in ("courses","capo","root","scale","customFormula","frets")):
        result["scalePosition"]=""
    for key, lower, upper in (("frets", 12, 36), ("capo", 0, 12), ("fromFret", 0, 36), ("toFret", 0, 36),
                              ("root", 0, 11), ("octaves", 1, 3), ("interval", 1, 12), ("bpm", 30, 240),
                              ("notesPerBeat", 1, 2), ("rounds", 1, 8), ("targets", 4, 48), ("duration", 0, 1800),
                              ("toleranceCents", 5, 75), ("ladderStep", 1, 20), ("maximumBpm", 30, 240)):
        integer(result[key], lower, upper, key)
    if result["fromFret"] > result["toFret"] or result["toFret"] > result["frets"] - result["capo"]:
        raise ValueError("The visible fret range must fit above the capo on this instrument")
    for key, choices in {"labels": ("notes", "degrees", "intervals", "fingers", "none"),
                         "handedness": ("left", "right"), "family": tuple(FAMILIES), "direction": ("up", "down", "both"),
                         "pattern": ("thirds", "groups3", "groups4"), "mode": ("wait", "timed", "free"),
                         "formula": ("majorTriad", "minorTriad", "diminishedTriad", "scaleDegrees")}.items():
        if result[key] not in choices:
            raise ValueError("Invalid " + key)
    if sorted(str(result["permutation"])) != list("1234"):
        raise ValueError("The finger pattern must contain 1, 2, 3 and 4 once each")
    result["permutation"] = str(result["permutation"])
    for key in ("click", "ladder", "connectPosition"):
        if type(result[key]) is not bool:
            raise ValueError(key + " must be on or off")
    if not isinstance(result["strings"], list) or len(result["strings"]) > len(result["courses"]):
        raise ValueError("Invalid string selection")
    for index in result["strings"]:
        integer(index, 0, len(result["courses"]) - 1, "String index")
    result["strings"] = sorted(set(result["strings"]))
    for key in ("instrumentLabel", "tuningLabel"):
        if not isinstance(result[key], str) or not result[key].strip() or len(result[key]) > 100:
            raise ValueError("Enter a short " + key)
    result["customFormula"] = formula(result["customFormula"])
    for key in ("customScales", "customTunings"):
        if not isinstance(result[key], list) or len(result[key]) > 16:
            raise ValueError("Up to 16 custom scales/tunings can be saved per player")
        names = set()
        for item in result[key]:
            if not isinstance(item, dict) or not isinstance(item.get("name"), str) or not 1 <= len(item["name"].strip()) <= 64 or item["name"] in names:
                raise ValueError("Give each saved custom item a unique short name")
            names.add(item["name"])
            if key == "customScales":
                formula(item.get("intervals"))
            else:
                courses(item.get("courses"))
    if result["scale"] != "custom" and result["scale"] not in SCALES:
        raise ValueError("Choose a listed scale or a custom formula")
    if result["maximumBpm"] < result["bpm"]:
        raise ValueError("The tempo ceiling must be at least the starting BPM")
    if result["scalePosition"] and not any(p["id"]==result["scalePosition"] for p in scale_positions(result)):
        raise ValueError("Choose All positions or a listed scale position for this tuning")
    return result


def note_name(midi):
    return NAMES[midi % 12] + str(midi // 12 - 1)


def intervals(config):
    return config["customFormula"] if config["scale"] == "custom" else SCALES[config["scale"]][1]


def scale_positions(config):
    """Connected pitch-derived positions; no claims about physical finger use."""
    offsets=intervals(config);limit=config["frets"]-config["capo"]
    if len(offsets) not in (5,7):return []
    per_string=2 if len(offsets)==5 else 3
    def frets(course):return [f for f in range(limit+1) if (course[0]+config["capo"]+f-config["root"])%12 in offsets]
    low=frets(config["courses"][0]);result=[]
    for index,anchor in enumerate(low):
        first=low[index:index+per_string]
        if len(first)!=per_string:continue
        center=(first[0]+first[-1])/2;cells=[]
        for string,course in enumerate(config["courses"]):
            available=frets(course);pairs=[available[i:i+per_string] for i in range(len(available)-per_string+1)]
            if not pairs:break
            chosen=first if string==0 else min(pairs,key=lambda p:(abs((p[0]+p[-1])/2-center),p[0]))
            cells.extend({"string":string,"fret":f} for f in chosen)
        if len(cells)!=len(config["courses"])*per_string:continue
        lo=min(c["fret"] for c in cells);hi=max(c["fret"] for c in cells)
        if hi-lo>6:continue
        degree=offsets.index((config["courses"][0][0]+config["capo"]+anchor-config["root"])%12)
        result.append({"id":str(anchor),"number":degree+1,"fromFret":lo,"toFret":hi,"cells":cells})
    return result


def positions(config):
    selected = config["strings"] or list(range(len(config["courses"])))
    result = []
    chosen=next((p for p in scale_positions(config) if p["id"]==config.get("scalePosition")),None) if config.get("scalePosition") and config["family"] in ("scale","sequence","recall","threeNps") else None
    if config.get("scalePosition") and config["family"] in ("scale","sequence","recall","threeNps") and chosen is None:
        raise ValueError("This scale position no longer fits. Choose All positions or a listed position in Fretboard Lab.")
    allowed={(c["string"],c["fret"]) for c in chosen["cells"]} if chosen else None
    if chosen and config.get("connectPosition"):
        shapes=scale_positions(config);index=next(i for i,p in enumerate(shapes) if p["id"]==chosen["id"])
        if index+1<len(shapes):allowed.update((c["string"],c["fret"]) for c in shapes[index+1]["cells"])
    for string in selected:
        for fret in range(config["fromFret"], config["toFret"] + 1):
            if allowed is not None and (string,fret) not in allowed:continue
            pitches = [note + config["capo"] + fret for note in config["courses"][string]]
            interval = (pitches[0] - config["root"]) % 12
            degree = intervals(config).index(interval) + 1 if interval in intervals(config) else None
            result.append({"string": string, "stringNumber": len(config["courses"]) - string, "fret": fret,
                           "midi": pitches[0], "pitches": pitches, "note": note_name(pitches[0]),
                           "interval": interval, "degree": degree, "root": interval == 0})
    return result


def signature(config):
    meaningful = {key: value for key, value in config.items() if key not in ("customScales", "customTunings", "labels", "handedness")}
    return hashlib.sha256(json.dumps(meaningful, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:20]


def plan(config, seed=0):
    config = settings(config)
    cells = positions(config)
    if not cells:
        raise ValueError("Choose a playable fret and string range")
    by_pitch = {}
    for cell in cells:
        for midi in cell["pitches"]:
            by_pitch.setdefault(midi, []).append(cell)
    rng = random.Random(seed)
    family = config["family"]
    steps = []
    previous = None
    def append(midi, prompt="", candidates=None, pitch_class=False, finger=None, root=None):
        nonlocal previous
        choices = candidates or by_pitch.get(midi, [])
        if not choices:
            raise ValueError("That pattern doesn't fit this range. Show more frets/strings, reduce octaves, or choose another root.")
        selected = min(choices, key=lambda cell: (abs(cell["fret"] - previous["fret"]) + abs(cell["string"] - previous["string"]) * 2) if previous else cell["fret"])
        previous = selected
        accepts = sorted({pitch for cell in choices for pitch in cell["pitches"] if pitch % 12 == midi % 12})
        steps.append({"index": len(steps), "midi": midi, "accepts": accepts if pitch_class else sorted(set(selected["pitches"])) if len(selected["pitches"]) > 1 else [midi],
                      "pitchClass": pitch_class, "note": note_name(midi), "prompt": prompt or "Play " + note_name(midi),
                      "position": {"string": selected["string"], "fret": selected["fret"]},
                      "alternatives": [{"string": cell["string"], "fret": cell["fret"]} for cell in choices][:64],
                      "finger": finger, "root": config["root"] if root is None else root})
    def scale_pitches(root=None):
        root = config["root"] if root is None else root
        roots = sorted(midi for midi in by_pitch if midi % 12 == root)
        offsets = intervals(config)
        for base in roots:
            sequence = [base + octave * 12 + offset for octave in range(config["octaves"]) for offset in offsets] + [base + config["octaves"] * 12]
            if all(midi in by_pitch for midi in sequence):
                return sequence
        raise ValueError("The selected scale/octaves don't fit this fret range. Expand the range, include more strings, or use fewer octaves.")
    if family in ("notes", "roots"):
        allowed = sorted({midi % 12 for midi in by_pitch}) if family == "notes" else [config["root"]]
        if family == "roots" and not any(midi % 12 == config["root"] for midi in by_pitch):
            raise ValueError("No root note appears in this range")
        prompts = []
        while len(prompts) < config["targets"]:
            batch = list(allowed); rng.shuffle(batch); prompts.extend(batch)
        for pc in prompts[:config["targets"]]:
            candidates = [cell for cell in cells if any(midi % 12 == pc for midi in cell["pitches"])]
            midi = min(pitch for pitch in by_pitch if pitch % 12 == pc)
            append(midi, f"Find {NAMES[pc]}" + (" — the root" if family == "roots" else " in any octave"), candidates, True)
    elif family == "threeNps":
        if len(intervals(config))!=7 or not config["scalePosition"] or config["connectPosition"]:
            raise ValueError("3NPS needs a seven-note scale and one selected position; turn Connect next position off")
        route=[]
        for string in config["strings"] or list(range(len(config["courses"]))):
            group=sorted((cell for cell in cells if cell["string"]==string),key=lambda cell:cell["fret"])
            if len(group)!=3:raise ValueError("Show the complete position: 3NPS needs all three notes on each selected string")
            route.extend(group)
        if config["direction"]=="down":route.reverse()
        elif config["direction"]=="both":route+=list(reversed(route[:-1]))
        for cell in route:
            append(cell["midi"],f"3NPS · suggested string/course {cell['stringNumber']}, fret {cell['fret']} · {cell['note']}",[cell])
    elif family == "positions":
        targets = [cell for cell in cells if any(midi % 12 == config["root"] for midi in cell["pitches"])]
        if not targets:
            raise ValueError("This note has no location in the chosen range")
        for cell in targets:
            midi = next(pitch for pitch in cell["pitches"] if pitch % 12 == config["root"])
            append(midi, f"Try {NAMES[config['root']]} at string {cell['stringNumber']}, fret {cell['fret']} (suggested position)", [cell])
    elif family == "octaves":
        roots = sorted(midi for midi in by_pitch if midi % 12 == config["root"] and midi + 12 in by_pitch)
        if not roots:
            raise ValueError("Include enough range for an octave pair")
        for base in roots[:config["targets"] // 2]:
            for midi in (base, base + 12, base):
                append(midi, "Root" if midi == base else "Play its octave above")
    elif family in ("chromatic", "spider"):
        first = max(1, config["fromFret"])
        if first + 3 > config["toFret"]:
            raise ValueError("Finger drills need four fretted positions; include at least frets 1–4")
        selected = config["strings"] or list(range(len(config["courses"])))
        if family == "spider" and len(selected) < 2:
            raise ValueError("Spider coordination needs at least two strings")
        for index, string in enumerate(selected):
            for order, finger in enumerate(config["permutation"]):
                target_string = selected[(index + order % 2) % len(selected)] if family == "spider" else string
                cell = next(cell for cell in cells if cell["string"] == target_string and cell["fret"] == first + int(finger) - 1)
                append(cell["midi"], f"Suggested finger {finger} · string {cell['stringNumber']}, fret {cell['fret']}", [cell], finger=int(finger))
    elif family == "intervals":
        roots = sorted(midi for midi in by_pitch if midi % 12 == config["root"] and midi + config["interval"] in by_pitch)
        if not roots:
            raise ValueError("The chosen root/interval doesn't fit the selected strings and frets")
        for base in roots[:max(1, config["targets"] // 3)]:
            for midi in (base, base + config["interval"], base):
                append(midi, "Root" if midi == base else "Play an octave above" if config["interval"] == 12 else "Play a " + INTERVALS[config["interval"]])
    elif family == "formula":
        offsets = {"majorTriad": [0, 4, 7], "minorTriad": [0, 3, 7], "diminishedTriad": [0, 3, 6], "scaleDegrees": intervals(config)}[config["formula"]]
        roots = sorted(midi for midi in by_pitch if midi % 12 == config["root"] and all(midi + offset in by_pitch for offset in offsets))
        if not roots:
            raise ValueError("Expand the fret/string range to fit this formula")
        for offset in offsets + [12]:
            if roots[0] + offset in by_pitch:
                append(roots[0] + offset, "Build the formula: " + ("octave" if offset == 12 else INTERVALS[offset]))
    else:
        if family == "transfer":
            for root in (config["root"], (config["root"] + 2) % 12, (config["root"] + 5) % 12):
                for midi in scale_pitches(root)[:8]:
                    append(midi, f"Move the phrase to {NAMES[root]} — play {note_name(midi)}", root=root)
        else:
            sequence = sorted(by_pitch) if config.get("scalePosition") and family in ("scale","sequence","recall","threeNps") else scale_pitches()
            if family == "sequence":
                size = {"thirds": 3, "groups3": 3, "groups4": 4}[config["pattern"]]
                sequence = [note for i in range(len(sequence) - size + 1) for note in ([sequence[i], sequence[i + 2]] if config["pattern"] == "thirds" else sequence[i:i + size])]
            if config["direction"] == "down":
                sequence = list(reversed(sequence))
            elif config["direction"] == "both":
                sequence += list(reversed(sequence[:-1]))
            for midi in sequence:
                append(midi)
    if not steps or len(steps) > 256:
        raise ValueError("Choose a shorter pattern or fewer octaves (up to 256 steps per phrase)")
    playable_minimum = min(by_pitch)
    if playable_minimum < 16:
        raise ValueError("This tuning reaches below the detector's supported pitch range")
    return {"id": signature(config), "title": FAMILIES[family][0], "instructions": FAMILIES[family][1],
            "settings": config, "steps": steps, "positionVerification": "pitch-only",
            "scaleName": "Custom" if config["scale"] == "custom" else SCALES[config["scale"]][0],
            "rootName": NAMES[config["root"]], "seed": seed}


def catalog():
    return {"scales": [{"id": key, "name": name, "intervals": offsets} for key, (name, offsets) in SCALES.items()],
            "families": [{"id": key, "name": name, "instructions": instructions} for key, (name, instructions) in FAMILIES.items()],
            "notes": list(NAMES), "intervals": list(INTERVALS), "defaults": DEFAULTS}
