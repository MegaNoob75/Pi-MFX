"""Named per-player guitar setups; active settings remain the working copy."""
import copy
import uuid

KEYS=("detection","lab","setup","setupSkipped","instrument","instrumentEnabled")
LIMIT=16

def snapshot(settings):return {k:copy.deepcopy(settings[k]) for k in KEYS if k in settings}

def ensure(settings):
    if not settings.get("guitars"):
        ident=uuid.uuid4().hex
        settings["guitars"]=[{"id":ident,"name":"Guitar 1","settings":snapshot(settings)}]
        settings["activeGuitar"]=ident
    rows=settings["guitars"]
    if settings.get("activeGuitar") not in {r["id"] for r in rows}:settings["activeGuitar"]=rows[0]["id"]
    return rows

def stash(settings):
    rows=ensure(settings)
    current=next(r for r in rows if r["id"]==settings["activeGuitar"])
    current["settings"]=snapshot(settings)

def select(settings,ident):
    rows=ensure(settings);target=next((r for r in rows if r["id"]==ident),None)
    if target is None:raise ValueError("Guitar setup not found")
    stash(settings)
    for key in KEYS:settings.pop(key,None)
    settings.update(copy.deepcopy(target["settings"]));settings["activeGuitar"]=ident

def name(value):
    if not isinstance(value,str) or not value.strip() or len(value.strip())>64:raise ValueError("Enter a guitar name, up to 64 characters")
    return value.strip()

def create(settings,label):
    label=name(label);rows=ensure(settings)
    if len(rows)>=LIMIT:raise ValueError("Up to 16 guitar setups per player are supported")
    if any(r["name"].casefold()==label.casefold() for r in rows):raise ValueError("Choose a different guitar name")
    stash(settings)
    fresh={k:copy.deepcopy(settings[k]) for k in ("detection","lab") if k in settings}
    if "detection" in fresh:fresh["detection"].update(mode="pitch",expectedChord=[])
    ident=uuid.uuid4().hex;rows.append({"id":ident,"name":label,"settings":fresh})
    select(settings,ident);return ident

def rename(settings,label):
    label=name(label);rows=ensure(settings)
    if any(r["id"]!=settings["activeGuitar"] and r["name"].casefold()==label.casefold() for r in rows):raise ValueError("Choose a different guitar name")
    next(r for r in rows if r["id"]==settings["activeGuitar"])["name"]=label

def summary(settings):
    rows=ensure(settings)
    return [{"id":r["id"],"name":r["name"],"trained":bool((settings if r["id"]==settings["activeGuitar"] else r["settings"]).get("instrument"))} for r in rows]

def validate(settings,validate_detector,validate_lab,validate_model):
    rows=settings.get("guitars")
    if rows is None:return
    if not isinstance(rows,list) or not 1<=len(rows)<=LIMIT:raise ValueError("Invalid guitar setup list")
    seen=set();labels=set()
    for row in rows:
        if not isinstance(row,dict) or not isinstance(row.get("id"),str) or not 1<=len(row["id"])<=64 or row["id"] in seen:raise ValueError("Invalid guitar setup ID")
        seen.add(row["id"]);row["name"]=name(row.get("name"))
        if row["name"].casefold() in labels:raise ValueError("Duplicate guitar setup names")
        labels.add(row["name"].casefold());s=row.get("settings")
        if not isinstance(s,dict) or any(k not in KEYS for k in s):raise ValueError("Invalid guitar setup settings")
        if "setup" in s and not isinstance(s["setup"],dict):raise ValueError("Invalid guitar setup checks")
        for key in ("setupSkipped","instrumentEnabled"):
            if key in s and type(s[key]) is not bool:raise ValueError("Invalid guitar setup preference")
        if "detection" in s:s["detection"]=validate_detector(s["detection"])
        if "lab" in s:s["lab"]=validate_lab(s["lab"])
        if "instrument" in s and not validate_model(s["instrument"]):raise ValueError("Invalid guitar training examples")
    if settings.get("activeGuitar") not in seen:raise ValueError("Selected guitar setup is missing")
