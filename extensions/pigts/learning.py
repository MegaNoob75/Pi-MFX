"""Original guided learning recipes and bounded per-player navigation helpers."""
import json
import hashlib
import re

PATHS={
 "firstSteps":{"title":"I'm new to guitar","intro":"Learn what you see, find a few notes, then keep a simple pulse.","steps":[
  {"id":"connect","title":"Get your guitar ready","page":"settings","explain":"Create a player and use guided setup. Tune your guitar before practising.","task":"Finish the connection walkthrough, then return here."},
  {"id":"roots","title":"Find the home note","page":"practice","lab":{"family":"roots"},"explain":"The root is the note a scale is named after. R markers show its locations.","task":"Find the prompted root. Wait mode gives you time to listen and look."},
  {"id":"scale","title":"Play a small scale","page":"practice","lab":{"family":"scale","scale":"majorPentatonic"},"explain":"A major pentatonic scale has five notes per octave. The same notes repeat in different places.","task":"Play slowly up and down. Use Fretboard Lab to see the pattern first."},
  {"id":"pulse","title":"Keep a steady pulse","page":"rhythm","rhythm":{"family":"subdivisions","bpm":60,"division":1,"bars":2,"verification":"onset","accompaniment":"none"},"explain":"BPM means beats per minute. At 60 BPM there is one beat each second.","task":"Listen to the count-in, then make one clear attack on each marked beat."}]},
 "pentatonic":{"title":"Learn pentatonic shapes","intro":"Understand one shape, connect its neighbour and use the sound musically.","steps":[
  {"id":"explore","title":"See the five-note scale","page":"lab","lab":{"family":"scale","scale":"majorPentatonic"},"explain":"A shape is a route through the scale, not a different scale. Neighbouring shapes share notes.","task":"Choose a numbered position, tap its notes and watch the demonstration."},
  {"id":"play","title":"Make the shape familiar","page":"practice","lab":{"family":"scale","scale":"majorPentatonic"},"explain":"Accuracy and comfortable movement matter more than speed.","task":"Choose a position in the Lab, then use Practice this position in Wait mode."},
  {"id":"connect","title":"Join neighbouring shapes","page":"lab","lab":{"family":"scale","scale":"majorPentatonic"},"explain":"Shared notes are stepping stones between shapes. Look for the outlined overlap markers.","task":"Enable Connect next position in the Lab. Play one shared note, then move to a note in the neighbouring shape."},
  {"id":"sequence","title":"Break out of straight runs","page":"practice","lab":{"family":"sequence","scale":"majorPentatonic","pattern":"groups3"},"explain":"Groups of three change the order of notes while staying inside the scale.","task":"Play the short groups slowly, then try Scale Runner in Arcade."}]},
 "chords":{"title":"Build clean chord changes","intro":"Hear each pitch, build the chord, then connect two shapes.","steps":[
  {"id":"triad","title":"What makes a chord?","page":"practice","lab":{"family":"formula","formula":"majorTriad"},"explain":"A major triad contains a root, major third and fifth. Picking the notes separately helps you hear each one.","task":"Play the three prompted chord tones separately."},
  {"id":"build","title":"Build a chord one note at a time","page":"harmony","harmony":{"family":"buildChord","verification":"notes"},"explain":"Note-by-note checks help you find missing pitches. Strummed matching is an estimate and cannot prove every string is clean.","task":"Read the voicing diagram and play each requested pitch."},
  {"id":"changes","title":"Move between chords","page":"harmony","harmony":{"family":"chordChanges","verification":"notes"},"explain":"Prepare the next shape before moving. Begin at a comfortable pace.","task":"Practise the displayed changes, then review comfort and clarity in Progress → Review."}]},
 "timing":{"title":"Improve rhythm and timing","intro":"Build a pulse, divide it and keep it through silent clicks.","steps":[
  {"id":"beat","title":"Find the beat","page":"rhythm","rhythm":{"family":"subdivisions","division":1,"bpm":60,"bars":2,"verification":"onset","accompaniment":"none"},"explain":"The beat is a steady pulse; a subdivision splits it into smaller equal parts.","task":"Start with one attack per beat. Listen to the full count-in."},
  {"id":"divide","title":"Two notes per beat","page":"rhythm","rhythm":{"family":"subdivisions","division":2,"bpm":60,"bars":2,"verification":"onset","accompaniment":"none"},"explain":"Eighth notes divide each quarter-note beat into two parts: one-and, two-and.","task":"Keep the same beat while playing two evenly spaced attacks."},
  {"id":"gap","title":"Keep time without the click","page":"rhythm","rhythm":{"family":"gap","bpm":60,"bars":4,"verification":"onset","accompaniment":"none","click":"gap"},"explain":"Silent bars test your internal pulse. Keep counting when the sound disappears.","task":"Play through the quiet bars and check where you land when the click returns."}]}
}

# Pitch-derived shapes adapt to tuning and key; no copied fingering diagrams.
PATHS["threeNps"]={"title":"3NPS · three notes per string","intro":"Learn seven-note scale shapes one string at a time, then cross strings and connect positions. Use a comfortable reach; stop if a stretch hurts. Position numbers identify scale degrees, not CAGED chord shapes.","steps":[
    {"id":"explore","title":"Understand the three-note shape","page":"lab","threeNpsPosition":1,"lab":{"family":"threeNps","scale":"major","direction":"up"},"explain":"3NPS means three scale notes on each string. Bright notes show the selected shape; grey notes between them are skipped. The red/root marker identifies the home note, not necessarily the first note on every string.","task":"Use Focus view and Hear Pattern. Watch each group of three before the route moves to the next string. Fingering and picking are suggestions, not audio measurements."},
    *[{"id":"position"+str(number),"title":"Play 3NPS position "+str(number),"page":"practice","threeNpsPosition":number,"lab":{"family":"threeNps","scale":"major","direction":"up"},"explain":"Play three notes on the thickest string, then three on each following string. Alternate down/up picking if comfortable; because three is odd, the next string starts on the opposite stroke. Do not force a single fingering for every stretch.","task":"Start the exercise in Wait mode. Follow the suggested positions slowly; use Repeat for comfort before moving to the next shape."} for number in range(1,8)],
    {"id":"return","title":"Ascend and descend without losing the shape","page":"practice","threeNpsPosition":1,"lab":{"family":"threeNps","scale":"major","direction":"both"},"explain":"Reverse the route at its highest note. The turning note is played once before descending. Keep notes separate and the movement relaxed.","task":"Play a complete outward-and-return route. Then try the matching Scale Runner game, which uses pitch order rather than proving physical string choice."},
    {"id":"connect","title":"Shift between neighbouring 3NPS positions","page":"lab","threeNpsPosition":1,"lab":{"family":"scale","scale":"major","connectPosition":True},"explain":"Adjacent positions share notes at the same string/fret. Split-colour cells and segmented outlines identify the connection; shift the hand without changing the scale.","task":"Open Learn this pattern step by step, then Connect positions. Play the shared landmark, move into the next position and return. Repeat with other neighbouring positions in Lab."}
]}



def preferences(value):
    if not isinstance(value,dict):raise ValueError("Invalid learning preferences")
    done=value.get("done",[]);favorites=value.get("favorites",[])
    valid={p+":"+s["id"] for p,path in PATHS.items() for s in path["steps"]}
    if not isinstance(done,list) or len(done)>64 or any(not isinstance(x,str) or x not in valid for x in done):raise ValueError("Invalid learning steps")
    if not isinstance(favorites,list) or len(favorites)>24:raise ValueError("Up to 24 favourite exercises can be saved")
    ids=set()
    for item in favorites:
        if not isinstance(item,dict) or not isinstance(item.get("id"),str) or len(item["id"])>40 or item["id"] in ids or not isinstance(item.get("name"),str) or not 1<=len(item["name"])<=80 or item.get("page") not in ("practice","harmony","rhythm","arcade","listening","improvisation","repertoire","lessons") or not isinstance(item.get("settings"),dict):raise ValueError("Invalid favourite exercise")
        ids.add(item["id"])
    if len(json.dumps(value))>192*1024:raise ValueError("Learning preferences exceed 192 KiB")
    guided=value.get("guided",{})
    if not isinstance(guided,dict) or len(guided)>12:raise ValueError("Up to 12 guided return points are retained")
    for key,row in guided.items():
        if not isinstance(key,str) or not re.fullmatch(r"[a-f0-9]{20}",key) or not isinstance(row,dict) or row.get("stage") not in ("chunk","route","recall","connect") or type(row.get("section")) is not int or not 0<=row["section"]<64:raise ValueError("Invalid guided return point")
    return {"done":sorted(set(done)),"favorites":favorites,"guided":guided}


def trouble(progress,config,positions):
    playable={p for c in positions for p in c["pitches"]};rows=[]
    recent={}
    for run in progress.get("practiceSessions",[])[-5:]:
        for key,counts in run.get("byNote",{}).items():
            row=recent.setdefault(key,{"correct":0,"wrong":0,"missed":0})
            for field in row:row[field]+=counts.get(field,0)
    for key,counts in progress.get("practiceTotals",{}).get("byNote",{}).items():
        latest=recent.get(key,{})
        if sum(latest.values())>=3:counts=latest
        try:midi=int(key)
        except (TypeError,ValueError):continue
        correct=counts.get("correct",0);errors=counts.get("wrong",0)+counts.get("missed",0);attempts=correct+errors
        if midi in playable and errors>=2 and attempts>=3:rows.append({"midi":midi,"errors":errors,"attempts":attempts,"accuracy":round(correct*100/attempts)})
    return sorted(rows,key=lambda r:(r["accuracy"],-r["errors"],r["midi"]))[:3]


def appearance(value,previous=None):
    if not isinstance(value,dict):raise ValueError("Choose appearance settings")
    result={"theme":"","overlayOpacity":32,"noteSize":16,"fretNumberSize":18,"rootNoteColor":"#ffffff","scaleNoteColor":"#70bfff","otherNoteColor":"#263544","targetNoteColor":"#ffdf38","detectedNoteColor":"#ff62ce","previewInstrument":"acoustic","previewVolume":65,"previewSustainMs":1800,"contrast":False,"colourBlind":False,"reducedMotion":False,"focusOnStart":True,"trainingVisual":"board","density":"guided",**(previous or {})}
    result.update({k:v for k,v in value.items() if k in result})
    if not isinstance(result["theme"],str) or len(result["theme"])>120:raise ValueError("Choose a Pi-GTS theme")
    for key,lo,hi in (("overlayOpacity",10,65),("noteSize",12,24),("fretNumberSize",14,28),("previewVolume",0,100),("previewSustainMs",500,3000)):
        if type(result[key]) is not int or not lo<=result[key]<=hi:raise ValueError("Invalid "+key)
    for key in ("rootNoteColor","scaleNoteColor","otherNoteColor","targetNoteColor","detectedNoteColor"):
        if not isinstance(result[key],str) or not re.fullmatch(r"#[0-9a-fA-F]{6}",result[key]):raise ValueError("Choose a six-digit hex colour for "+key)
    if result["previewInstrument"] not in ("acoustic","clean","reference"):raise ValueError("Choose an acoustic guitar, clean electric guitar or reference tone")
    if any(type(result[k]) is not bool for k in ("contrast","colourBlind","reducedMotion","focusOnStart")) or result["density"] not in ("guided","compact","beginner"):raise ValueError("Invalid accessibility setting")
    if result["trainingVisual"] not in ("board","lanes","both"):raise ValueError("Choose a fretboard, string lanes or both")
    return result


def guided_plan(config, stage, section, music):
    """Four-note chunks, full route and recall use the normal scoring pipeline."""
    if stage not in ("chunk","route","recall","connect") or type(section) is not int or section<0:
        raise ValueError("Choose a guided stage and section")
    config=music.settings({"family":"scale","mode":"wait","click":False,"rounds":1,"duration":0,"ladder":False,"octaves":1},config)
    if stage=="connect":
        if not config["scalePosition"] or not config["connectPosition"]:
            raise ValueError("Select a position and enable Connect next position in Fretboard Lab first")
    lesson=music.plan(config)
    key=guided_key(config)
    if stage=="connect":
        shapes=music.scale_positions(config);index=next((i for i,p in enumerate(shapes) if p["id"]==config["scalePosition"]),-1)
        if index<0 or index+1>=len(shapes):raise ValueError("Choose a position with a neighbouring shape")
        first={(c["string"],c["fret"]) for c in shapes[index]["cells"]};second={(c["string"],c["fret"]) for c in shapes[index+1]["cells"]}
        board={(c["string"],c["fret"]):c for c in music.positions(config)}
        shared=sorted(first&second&board.keys());destination=sorted((second-first)&board.keys())
        if not shared or not destination:raise ValueError("These positions have no playable crossing point")
        crossing=[]
        for start in shared[:2]:
            end=min(destination,key=lambda c:(abs(c[0]-start[0]),abs(c[1]-start[1])))
            for position,label in ((start,"Shared landmark"),(end,"Move into next pattern"),(start,"Return to shared landmark")):
                if position not in board:raise ValueError("Widen the fret range to include both connected positions")
                cell=board[position];step=dict(lesson["steps"][0]);step.update(midi=cell["midi"],accepts=[cell["midi"]],note=music.note_name(cell["midi"]),position={"string":position[0],"fret":position[1]},alternatives=[],prompt=label+" · "+music.note_name(cell["midi"]))
                crossing.append(step)
        lesson["steps"]=crossing
    if stage=="chunk":
        start=section*4
        if start>=len(lesson["steps"]):raise ValueError("This section is outside the current pattern")
        lesson["steps"]=lesson["steps"][start:start+4]
    for index,step in enumerate(lesson["steps"]):step["index"]=index
    if stage=="recall":lesson["settings"]["family"]="recall"
    lesson["guided"]={"key":key,"stage":stage,"section":section}
    lesson["title"]="Guided pattern · "+({"chunk":"section "+str(section+1),"route":"whole route","recall":"from memory","connect":"connected positions"}[stage])
    lesson["id"]=hashlib.sha256(json.dumps([lesson["id"],stage,section,"guided-v1"]).encode()).hexdigest()[:20]
    return lesson


def guided_key(config):
    keys=("root","scale","customFormula","courses","capo","fromFret","toFret","strings","scalePosition","connectPosition","direction")
    return hashlib.sha256(json.dumps({k:config.get(k) for k in keys},sort_keys=True).encode()).hexdigest()[:20]
