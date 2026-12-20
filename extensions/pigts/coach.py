"""Transparent local workout suggestions; no network, account or opaque model."""
import time

PATHWAYS={
    "bluesRock":[("harmony","bends","Bend intonation"),("rhythm","shuffle","Shuffle groove"),("listening","motif","Develop a blues/rock motif")],
    "metal":[("harmony","synchronization","Synchronize hands"),("harmony","stringSkipping","Wide-string patterns"),("rhythm","subdivisionSwitch","Subdivision control")],
    "funk":[("rhythm","muted","Muted attacks"),("rhythm","syncopation","Syncopated groove"),("listening","space","Phrasing and space")],
    "fingerstyle":[("harmony","alternatingBass","Thumb independence"),("harmony","fingerArpeggio","Arpeggio preparation"),("harmony","melodyBass","Bass and melody")],
    "classical":[("harmony","fingerAlternation","Alternating fingers"),("harmony","crossPicking","Separated arpeggio notes"),("listening","transcription","Hear and reproduce a phrase")],
    "jazz":[("harmony","guideTones","Thirds and sevenths"),("harmony","voiceLeading","Economical voice leading"),("listening","guideTones","Guide-tone improvisation")],
}


def workout(progress,pathway="bluesRock",minutes=15):
    if pathway not in PATHWAYS or type(minutes) is not int or not 5<=minutes<=60:raise ValueError("Choose a pathway and 5–60 minutes")
    now=time.time();items=[]
    for namespace,family,title in PATHWAYS[pathway]:
        bucket=progress.get(namespace+"Totals",{}).get("byFamily",{}).get(family,{})
        graded=bucket.get("correct",0)+bucket.get("wrong",0)+bucket.get("missed",0)
        accuracy=bucket.get("correct",0)/graded if graded else None
        reviews=[r for r in progress.get("listeningReview",{}).values() if namespace=="listening" and r["family"]==family]
        due=any(r["due"]<=now for r in reviews)
        reason="Scheduled ear review is due" if due else "Build a baseline for this skill" if accuracy is None else f"Recorded accuracy {round(accuracy*100)}%; compare the same musical settings"
        priority=2 if due else 1 if accuracy is None else 1-accuracy
        items.append({"id":namespace+":"+family,"page":namespace,"family":family,"title":title,"minutes":max(1,minutes//3),"reason":reason,"priority":priority})
    # Prefer due/less reliable work without overwriting the player's chosen setup.
    items.sort(key=lambda x:-x["priority"])
    items.insert(0,{"id":"practice:chromatic","page":"practice","family":"chromatic","title":"Warm up slowly","minutes":1,"reason":"Separate each note at a comfortable pace. Stop if your hands feel strained.","priority":0})
    items.append({"id":"arcade:noteHunt","page":"arcade","family":"noteHunt","title":"Finish with Note Hunt","minutes":1,"reason":"Apply note knowledge in a short game. Accuracy before speed.","priority":0})
    for item in items:item["minutes"]=max(1,minutes//len(items))
    items[1]["minutes"]+=minutes-sum(x["minutes"] for x in items)
    due=sorted((r for r in progress.get("listeningReview",{}).values() if r["due"]<=now),key=lambda r:r["due"])[:12]
    return {"pathway":pathway,"minutes":minutes,"items":items,"due":due,"basis":"Original pathway recipes, lifetime accuracy and local spaced-review dates. Suggestions are guidance, not a diagnosis or a performance assessment."}
