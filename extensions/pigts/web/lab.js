/* Fretboard Lab and practice UI. The service remains the grading authority. */
(() => {
    "use strict";
    const bridge=window.pigtsSetupBridge, $=id => document.getElementById(id);
    const ns="http://www.w3.org/2000/svg";
    let snapshot=bridge.getState(), catalog=null, config=null, model=null, profile="", tab="board", family="notes";
    let session=null, sessionBoot="", streamSequence=0, busy=false, generation=0, seed=0, debounce=0;
    let observedMode=snapshot?.detectorConfig?.mode,observedGuitar=snapshot?.activeGuitar||"",lastChordDisplay=null,lastChordStableAt=0;
    let latestPitch=null, latestPitchAt=0, nodes=[], boardSignature="", hintUntil=0, hitUntil=0, feedbackId=-1;
    let clickOwned=false, clickTask=null, tempoRequest="", tempoFailed=false, demo=null, audio=null;
    let stats=null, finishedId="", demoIndex=-1, stopped=false, initialized=false, arcadePending=false;
    const tunings=new Map();
    const positionColours=["#00dcff","#aa87ff","#ffe13b","#448aff","#ff55cd","#70f36b","#ff9f32"];
    let boardView="auto",observedLab="";
    const studyVoices=new Set();
    function stopStudyAudio(){for(const voice of studyVoices){try{voice.stop();}catch{}}studyVoices.clear();}
    const controls={"lab-root":"root","lab-scale":"scale","lab-frets":"frets","lab-capo":"capo","lab-from":"fromFret","lab-to":"toFret",
        "lab-labels":"labels","lab-hand":"handedness","practice-mode":"mode","practice-direction":"direction","practice-octaves":"octaves",
        "practice-bpm":"bpm","practice-subdivision":"notesPerBeat","practice-rounds":"rounds","practice-duration":"duration","practice-targets":"targets",
        "practice-pattern":"pattern","practice-interval":"interval","practice-permutation":"permutation","practice-formula":"formula",
        "practice-tolerance":"toleranceCents","practice-ladder-step":"ladderStep","practice-ceiling":"maximumBpm"};
    const numeric=new Set(["frets","capo","fromFret","toFret","root","octaves","bpm","notesPerBeat","rounds","duration","targets","interval","toleranceCents","ladderStep","maximumBpm"]);
    const names=["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"];
    const contrastInk=hex=>{const rgb=hex.slice(1).match(/../g).map(v=>parseInt(v,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4),l=rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;return (l+.05)/.05>=1.05/(l+.05)?"#000000":"#ffffff";};
    const noteName=midi => names[((midi%12)+12)%12]+(Math.floor(midi/12)-1);
    const same=(a,b) => JSON.stringify(a)===JSON.stringify(b);
    const text=(id,value) => { if($(id).textContent!==String(value)) $(id).textContent=String(value); };
    const message=value => text("lab-message",value || "");
    const isActive=() => !!session?.active;
    const svg=(tag,attributes={},parent=null) => { const node=document.createElementNS(ns,tag); for(const [key,value] of Object.entries(attributes)) node.setAttribute(key,String(value)); if(parent) parent.append(node); return node; };
    function updateDisabled() {
        const locked=busy || arcadePending || isActive();
        const shapeIndex=(model?.positions||[]).findIndex(p=>p.id===config?.scalePosition);
        $("lab-connect").disabled=locked||shapeIndex<0||shapeIndex+1>=(model?.positions?.length||0);
        $("lab-position").disabled=locked||!model?.positions?.length;$("lab-position-practice").disabled=locked||!config?.scalePosition;
        for(const field of $("lab-config").querySelectorAll("input,select,button")) field.disabled=locked;
        for(const field of $("practice-options").querySelectorAll("input,select")) field.disabled=locked;
        for(const id of ["practice-pattern","practice-interval","practice-permutation","practice-formula","practice-tolerance","practice-ladder-step","practice-ceiling","practice-click","practice-ladder","practice-shuffle"]) $(id).disabled=locked;
        for(const button of $("lab-lessons").querySelectorAll("button")) button.disabled=locked;
        $("practice-start").disabled=locked || !model?.plan;
        $("lab-demo").disabled=locked || !model?.plan;
        $("setup-open").disabled=isActive() || arcadePending;
        $("lab-chord-finder").disabled=locked;
        $("lab-chord-finder").textContent=snapshot?.detectorConfig?.mode==="chord"?"Return to note tracking":"Live chord finder · experimental";
        $("practice-stop").hidden=!isActive() || session?.kind==="arcade";
        $("lab-hint").disabled=arcadePending || (isActive() && ["arcade","harmony","rhythm","repertoire","listening"].includes(session?.kind));
        if($("practice-stop-top")) $("practice-stop-top").hidden=!isActive() || session?.kind==="arcade";
        $("practice-start").hidden=isActive();
        $("lab-config").hidden=isActive() || tab==="progress";
        $("lab").classList.toggle("practicing",isActive());
    }
    async function run(work) {
        if(busy) return;
        busy=true; message(""); updateDisabled();
        try { await work(); } catch(error) { message(error.message); }
        finally { busy=false; updateDisabled(); }
    }
    function changeTab(next) {
        window.pigtsPages.go(next);
    }
    window.addEventListener("pigts:page",event=>{
        tab=event.detail.page==="lab" ? "board" : event.detail.page;
        updateDisabled();
        if(tab!=="practice")stopStudyAudio();
        if(tab==="progress" && initialized) void refreshStats().catch(error=>message(error.message));
    });
    function chosenTuning() {
        const key=$("lab-tuning").value;
        if(key.startsWith("custom:")) { const item=config.customTunings[Number(key.split(":")[1])]; return {courses:item.courses,instrumentLabel:`${item.courses.length}-course custom instrument`,tuningLabel:item.name}; }
        return tunings.get(key) || {courses:config.courses,instrumentLabel:config.instrumentLabel,tuningLabel:config.tuningLabel};
    }
    function read() {
        const value={...config,...chosenTuning(),family};
        for(const [id,key] of Object.entries(controls)) value[key]=numeric.has(key) ? Number($(id).value) : $(id).value;
        if(value.scale.startsWith("saved:")) { value.customFormula=config.customScales[Number(value.scale.split(":")[1])].intervals; value.scale="custom"; }
        value.click=$("practice-click").checked; value.ladder=$("practice-ladder").checked;
        value.maximumBpm=Math.max(value.bpm,value.maximumBpm);
        value.strings=same(value.courses,config.courses) ? [...$("lab-strings").querySelectorAll("input:checked")].map(input=>Number(input.value)) : [];
        if(!value.strings.length) value.strings=[];
        value.toFret=Math.min(value.toFret,value.frets-value.capo);
        return value;
    }
    function fill() {
        if(!config || !catalog) return;
        family=config.family;
        const tuning=$("lab-tuning"); tuning.replaceChildren(new Option(`${config.instrumentLabel} · ${config.tuningLabel}`,"current"));
        for(const [key,value] of tunings) tuning.add(new Option(`${value.instrumentLabel} · ${value.tuningLabel}`,key));
        config.customTunings.forEach((item,index)=>tuning.add(new Option(`Saved · ${item.name}`,`custom:${index}`)));
        const customIndex=config.customTunings.findIndex(item=>item.name===config.tuningLabel && same(item.courses,config.courses));
        if(customIndex>=0) tuning.value=`custom:${customIndex}`;
        const scale=$("lab-scale"); scale.replaceChildren(...catalog.scales.map(item=>new Option(item.name,item.id)),new Option("Custom formula","custom"));
        config.customScales.forEach((item,index)=>scale.add(new Option(`Saved · ${item.name}`,`saved:${index}`)));
        for(const [id,key] of Object.entries(controls)) $(id).value=config[key];
        if(config.scale==="custom") { const index=config.customScales.findIndex(item=>same(item.intervals,config.customFormula)); if(index>=0) scale.value=`saved:${index}`; }
        $("practice-click").checked=config.click; $("practice-ladder").checked=config.ladder;
        const strings=$("lab-strings"); strings.replaceChildren();
        config.courses.forEach((course,index)=>{ const label=document.createElement("label"),input=document.createElement("input"); input.type="checkbox"; input.value=index; input.checked=!config.strings.length || config.strings.includes(index); label.append(input,document.createTextNode(`${config.courses.length-index} · ${course.map(noteName).join("/")}`)); strings.append(label); input.addEventListener("change",schedule); });
        for(const button of $("lab-lessons").querySelectorAll("button")) button.setAttribute("aria-pressed",String(button.dataset.family===family));
        text("lab-instructions",catalog.families.find(item=>item.id===family)?.instructions || "");
        $("lab-formula").value=config.customFormula.join(" ");
        $("lab-tuning-notes").value=config.courses.map(course=>course.map(noteName).join("/")).join(" ");
        const positions=$("lab-position");positions.replaceChildren(new Option("All positions",""),...(model?.positions||[]).map(p=>new Option(`Position ${p.number} · frets ${p.fromFret}–${p.toFret}`,p.id)));positions.value=config.scalePosition||"";$("lab-connect").checked=!!config.connectPosition;
        positions.disabled=busy||isActive()||!(model?.positions?.length);$("lab-position-practice").disabled=busy||isActive()||!positions.value;
        text("lab-position-help",model?.positions?.length ? "Pitch-derived positions: two notes per string for pentatonic, three for seven-note scales. Colour and P number identify each shape. Shared fret cells split into separate colours; a split-colour note outline confirms that exact note belongs to both patterns. Tap a note to see its pattern numbers. Open notes use the same colours. Positions repeat an octave higher. Select one, then practice it. Use Focus for larger notes. OPEN is before the nut; fret 1 is after it. String locations are suggestions, verified by pitch." : "Position overlays support five- and seven-note scales. This scale uses the full-neck view. OPEN is before the nut; fret 1 is after it.");
        boardSignature=""; updateDisabled();
    }
    async function apply(save=true,patch=null) {
        if(isActive()) throw Error("Finish the session before changing the pattern.");
        stopDemo();
        const token=++generation;
        const value=patch ? {...config,...patch} : read();
        const result=await bridge.call(save ? "lab/settings" : "lab/preview",{settings:value,seed});
        if(token!==generation) return null;
        config=result.lab; observedLab=JSON.stringify(config); model=result; fill();
        message(result.planError || "");
        return result;
    }
    function schedule() { clearTimeout(debounce); debounce=setTimeout(()=>run(()=>apply()),120); }
    function currentTarget(now=performance.now()) {
        if(demoIndex>=0)return demo?.steps[demoIndex]||null;
        if(isActive())return session.arcade?.memory?.preview?{position:session.arcade.memory.position}:session.target;
        return now<hintUntil?model?.plan?.steps[0]:null;
    }
    function targetCells(target) {
        const cells=target?.targetKind==="chord" ? target.positions||[] : target?.position ? [target.position] : [];
        return cells.filter(cell=>Number.isInteger(cell?.string)&&Number.isInteger(cell?.fret));
    }
    function liveChordIdentity(now=performance.now()) {
        const chordMode=snapshot?.detectorConfig?.mode==="chord"||isActive()&&currentTarget(now)?.targetKind==="chord";
        if(chordMode&&now-latestPitchAt<750&&latestPitch?.display&&"chord" in latestPitch.display)return latestPitch.display.chord;
        return chordMode&&now-latestPitchAt<750&&now-lastChordStableAt<300&&latestPitch?.rms>=(snapshot?.detectorConfig?.gate||.0025)?lastChordDisplay:null;
    }
    function drawBoard() {
        if(!model || !config) return;
        const target=currentTarget();
        const root=target?.root ?? config.root, required=targetCells(target);
        const heard=liveChordIdentity();
        const heardPcs=(heard?.stable||heard?.tonesStable)?heard.pitchClasses||[]:[];
        const hidePattern=isActive()&&(session.family==="recall"||session.arcade?.memory)&&performance.now()>hintUntil&&demoIndex<0;
        const shapes=model.positions||[],selectedPosition=shapes.find(p=>p.id===config.scalePosition),neighbour=config.connectPosition&&selectedPosition?shapes[shapes.indexOf(selectedPosition)+1]:null;
        const opacity=Number(document.documentElement.style.getPropertyValue("--gts-overlay-opacity"))||.32,appearance=snapshot?.appearance||{},noteSize=appearance.noteSize||16;
        const colours=appearance.colourBlind?["#56b4e9","#f0e442","#cc79a7","#0072b2","#e69f00","#009e73","#ffffff"]:positionColours;
        const colour=(role,key,fallback)=>document.documentElement.style.getPropertyValue("--gts-note-"+role)||appearance[key]||fallback;
        const noteColours={root:colour("root","rootNoteColor","#ffffff"),scale:colour("scale","scaleNoteColor","#70bfff"),other:colour("other","otherNoteColor","#263544"),target:colour("target","targetNoteColor","#ffdf38"),detected:colour("detected","detectedNoteColor","#ff62ce")};
        let from=0,to=config.frets-config.capo;
        if(boardView!=="full"&&(boardView!=="auto"||isActive()||demoIndex>=0)) {
            const focus=["follow","auto"].includes(boardView)&&target?.position ? target.position.fret : null;
            if(selectedPosition){from=Math.max(0,selectedPosition.fromFret-1);to=Math.min(to,Math.max(selectedPosition.toFret,neighbour?.toFret||0)+1);}
            else if(focus!==null){from=Math.max(0,Math.min(to-6,Math.floor(focus/7)*7-1));to=Math.min(to,from+7);}
        }
        // A selected scale box must never crop a currently instructed note.
        if(isActive()||demoIndex>=0) for(const cell of required){from=Math.min(from,cell.fret);to=Math.max(to,cell.fret);}
        const viewportWidth=$("lab-board-scroll").clientWidth,viewportHeight=window.innerHeight;
        const signature=JSON.stringify([appearance.density==="beginner"?[required,heardPcs]:null,viewportWidth,viewportHeight,hidePattern,opacity,noteSize,noteColours,appearance.fretNumberSize,appearance.density,appearance.contrast,appearance.colourBlind,config.connectPosition,from,to,boardView,config.scalePosition,$("lab-overlays").checked,config.courses,config.capo,config.fromFret,config.toFret,config.labels,config.handedness,config.scale,config.customFormula,config.strings,root]);
        if(signature===boardSignature) return;
        boardSignature=signature;
        const board=$("lab-board"), count=config.courses.length, first=Math.max(1,from), columns=to-first+1;
        const width=Math.max(900,columns*44+200),left=200,right=35;
        const scale=Math.max(280,viewportWidth-24)/width,available=Math.max(210,Math.min(560,viewportHeight-$("lab-board-scroll").getBoundingClientRect().top-115)),top=Math.max(62,42/scale);
        const step=(width-left-right)/columns,horizontalRadius=Math.min(21/scale,step*.42),fretLabelSize=Math.min((appearance.fretNumberSize||18)/scale,step*.82);
        const stringGap=Math.max(42,Math.min(110,(available/scale-top-horizontalRadius-fretLabelSize-12/scale)/Math.max(1,count-1)));
        const noteRadius=Math.min(horizontalRadius,stringGap*.42),labelSize=Math.min(noteSize/scale,step*.5,stringGap*.5),openCenter=116,laneHalf=noteRadius+4/scale;
        // Keep labels beyond the physical board edge, including note-ring clearance.
        const boardPadding=Math.max(24,noteRadius+10/scale),boardTop=top-boardPadding,boardBottom=top+(count-1)*stringGap+boardPadding;
        const footerTextSize=Math.max(fretLabelSize,Math.min(16,appearance.fretNumberSize||18)/scale);
        const fretBaseline=boardBottom+10/scale+footerTextSize,height=Math.max(230,fretBaseline+8/scale);
        const noteX=fret=>fret===0 ? openCenter : left+(fret-first+.5)*step;
        const mirror=x=>config.handedness==="left" ? width-x : x;
        board.setAttribute("viewBox",`0 0 ${width} ${height}`); board.style.minWidth="0";
        board.style.setProperty("--gts-target-ink",contrastInk(noteColours.target));
        board.replaceChildren(); nodes=[];
        const defs=svg("defs",{},board),wood=svg("linearGradient",{id:"gts-wood",x1:0,y1:0,x2:0,y2:1},defs),metal=svg("linearGradient",{id:"gts-metal",x1:0,y1:0,x2:0,y2:1},defs);
        for(const [offset,color] of [["0%","#344044"],["14%","#1d292e"],["50%","#28383b"],["100%","#16232b"]]) svg("stop",{offset,"stop-color":color},wood);
        for(const [offset,color] of [["0%","#e1e8ec"],["45%","#a0b2c1"],["100%","#536b7a"]]) svg("stop",{offset,"stop-color":color},metal);
        svg("rect",{x:28,y:boardTop,width:width-56,height:boardBottom-boardTop,rx:14,fill:"url(#gts-wood)",stroke:"#5b6b6c","stroke-width":2},board);
        for(let i=0;i<18;i++) svg("line",{x1:30,x2:width-30,y1:top-20+i*((count-1)*stringGap+40)/18,y2:top-20+i*((count-1)*stringGap+40)/18,stroke:"#91a18c",opacity:.035},board);
        if(from===0){svg("rect",{x:mirror(openCenter)-laneHalf,y:boardTop,width:2*laneHalf,height:boardBottom-boardTop,rx:12,fill:"#0b1721",stroke:"#6c899c","stroke-dasharray":"3 4"},board);const open=svg("text",{x:mirror(openCenter),y:fretBaseline,fill:"#cee4ed","text-anchor":"middle","font-size":Math.min(16,appearance.fretNumberSize||18)/scale,"font-weight":750},board);open.textContent=config.capo?`CAPO ${config.capo}`:"OPEN";}
        const visibleShapes=shapes.filter(pos=>!selectedPosition||pos.id===selectedPosition.id||pos.id===neighbour?.id);
        const membership=new Map();
        for(const pos of visibleShapes)for(const cell of pos.cells){const key=cell.string+":"+cell.fret;if(!membership.has(key))membership.set(key,[]);membership.get(key).push(pos);}
        if(!hidePattern&&$("lab-overlays").checked){
            for(let string=0;string<count;string++){
                const row=count-1-string,y1=row===0?boardTop:top+(row-.5)*stringGap,y2=row===count-1?boardBottom:top+(row+.5)*stringGap;
                const regions=visibleShapes.map(pos=>{const cells=pos.cells.filter(c=>c.string===string&&c.fret>=from&&c.fret<=to);if(!cells.length)return null;const a=Math.min(...cells.map(c=>c.fret)),b=Math.max(...cells.map(c=>c.fret));return {pos,a,b,colour:colours[(pos.number-1)%colours.length]};}).filter(Boolean);
                // Split shared regions into separate colours rather than blending or hiding one.
                for(let fret=from===0?0:first;fret<=to;fret++){
                    const members=regions.filter(r=>r.a<=fret&&fret<=r.b);if(!members.length)continue;
                    const start=fret===0?openCenter-laneHalf:left+(fret-first)*step,span=fret===0?2*laneHalf:step;
                    members.forEach((region,index)=>{const a=start+span*index/members.length,b=start+span*(index+1)/members.length,x1=mirror(a),x2=mirror(b);svg("rect",{x:Math.min(x1,x2),y:y1,width:Math.abs(x2-x1),height:y2-y1,fill:region.colour,"fill-opacity":opacity},board);});
                }
                // Do not bridge the gap between the open-string lane and the nut.
                for(const region of regions){
                    const lo=Math.max(first,region.a);if(lo>region.b)continue;
                    const x1=mirror(left+(lo-first)*step+1/scale),x2=mirror(left+(region.b-first+1)*step-1/scale);svg("rect",{x:Math.min(x1,x2),y:y1+1/scale,width:Math.abs(x2-x1),height:Math.max(1,y2-y1-2/scale),rx:3/scale,fill:"none",stroke:region.colour,"stroke-opacity":.9,"stroke-width":1.6/scale},board);
                }
            }
            for(const pos of visibleShapes){const anchor=Number(pos.id);if(anchor<from||anchor>to)continue;const x=mirror(noteX(anchor)),colour=colours[(pos.number-1)%colours.length];const label=svg("text",{x,y:Math.max(20,16/scale),fill:colour,"font-size":Math.min(14/scale,20),"font-weight":800,"text-anchor":"middle","paint-order":"stroke",stroke:"#08121d","stroke-width":3/scale},board);label.textContent=`P${pos.number}`;}
        }
        for(let i=0;i<=columns;i++) { const x=mirror(left+i*step); svg("line",{x1:x,x2:x,y1:boardTop+1,y2:boardBottom-1,stroke:i===0 && first===1 ? "#d0d8d7" : "#8b9b9d","stroke-width":i===0 && first===1 ? 7 : 3},board); }
        for(let fret=first;fret<=to;fret++) {
            const x=mirror(noteX(fret)),absolute=fret+config.capo;
            const label=svg("text",{x,y:fretBaseline,fill:"#a4bacb","text-anchor":"middle","font-size":fretLabelSize,"font-weight":750},board); label.textContent=fret===0 ? config.capo ? `Capo ${config.capo}` : "Open" : String(fret);
            if([3,5,7,9,12,15,17,19,21,24,27,29,31,33,36].includes(absolute)) {
                const mid=top+(count-1)*stringGap/2;
                for(const offset of absolute%12===0 ? [-12,12] : [0]) svg("circle",{cx:x,cy:mid+offset,r:5,fill:"#c5c8ae",opacity:.20},board);
            }
        }
        config.courses.forEach((course,index)=>{
            const y=top+(count-1-index)*stringGap,visible=!config.strings.length || config.strings.includes(index);
            const label=svg("text",{x:mirror(42),y:y+5,fill:visible ? "#c9dbe5" : "#526577","text-anchor":"middle","font-size":12/scale},board); label.textContent=String(count-index);const tuningLabel=svg("title",{},label);tuningLabel.textContent=course.map(note=>noteName(note+config.capo)).join("/");
            svg("line",{x1:mirror(from===0?openCenter-laneHalf:left),x2:mirror(width-right),y1:y,y2:y,stroke:"url(#gts-metal)","stroke-width":1.4+(count-index)*.42,opacity:visible ? .9 : .25},board);
        });
        const offsets=config.scale==="custom" ? config.customFormula : catalog.scales.find(item=>item.id===config.scale).intervals;
        for(const cell of model.neck||model.board) {
            if(cell.fret<from||cell.fret>to)continue;
            const x=mirror(noteX(cell.fret)),y=top+(count-1-cell.string)*stringGap;
            const interval=((cell.midi-root)%12+12)%12,degree=offsets.indexOf(interval)+1,isRoot=interval===0,inScale=degree>0;
            const inSelected=selectedPosition?.cells.some(c=>c.string===cell.string&&c.fret===cell.fret),inNeighbour=neighbour?.cells.some(c=>c.string===cell.string&&c.fret===cell.fret),inside=!selectedPosition||inSelected||inNeighbour;
            const members=membership.get(cell.string+":"+cell.fret)||[],shared=members.length>1;
            if(appearance.density==="beginner"&&!inScale&&!heardPcs.includes(cell.midi%12)&&!required.some(p=>p.string===cell.string&&p.fret===cell.fret))continue;
            const group=svg("g",{class:"gts-fret-note"+(cell.fret===0?" open-note":""),opacity:inside?1:.28,tabindex:0,role:"button","data-gts-note":"1","aria-label":`${cell.note}, string or course ${count-cell.string}, fret ${cell.fret} above capo`},board);
            svg("rect",{x:x-23,y:y-24,width:46,height:48,fill:"transparent"},group);
            if(!hidePattern&&$("lab-overlays").checked&&members.length){
                const radius=noteRadius+2.5/scale;
                members.forEach((pos,index)=>svg(cell.fret===0?"rect":"circle",{cx:x,cy:y,r:radius,x:x-radius,y:y-radius,width:2*radius,height:2*radius,rx:10,fill:"none",stroke:colours[(pos.number-1)%colours.length],"stroke-width":3/scale,pathLength:members.length,"stroke-dasharray":`1 ${members.length-1}`,"stroke-dashoffset":-index,transform:`rotate(-90 ${x} ${y})`,class:"pattern-membership"},group));
                const description=svg("title",{},group);description.textContent=`${cell.note} · ${members.map(pos=>"P"+pos.number).join(" + ")}${shared?" · shared position":""}`;
            }
            if(shared&&!hidePattern&&selectedPosition&&$("lab-overlays").checked)svg("circle",{cx:x,cy:y,r:noteRadius+3/scale,fill:"none",stroke:"#ffffff","stroke-width":3/scale,"stroke-dasharray":`${2/scale} ${3/scale}`},group);
            svg("circle",{cx:x,cy:y,r:noteRadius+5/scale,class:"live-ring",fill:"none",stroke:noteColours.detected,"stroke-width":3/scale},group);
            svg("circle",{cx:x,cy:y,r:noteRadius+8/scale,class:"target-halo",fill:"none",stroke:"#ffffff","stroke-width":7/scale},group);
            svg("circle",{cx:x,cy:y,r:noteRadius+8/scale,class:"target-ring",fill:"none",stroke:noteColours.target,"stroke-width":4/scale},group);
            const marker=svg("text",{x,y:y-noteRadius-11/scale,"text-anchor":"middle","font-size":14/scale,"font-weight":900,fill:noteColours.target,stroke:"#06121c","stroke-width":2/scale,"paint-order":"stroke",class:"target-marker","aria-hidden":"true"},group);marker.textContent="▼";
            svg(cell.fret===0?"rect":"circle",{cx:x,cy:y,r:noteRadius,x:x-noteRadius,y:y-noteRadius,width:2*noteRadius,height:2*noteRadius,rx:8,class:"note-base",fill:isRoot?noteColours.root:inScale?noteColours.scale:noteColours.other,stroke:contrastInk(isRoot?noteColours.root:inScale?noteColours.scale:noteColours.other),"stroke-width":(appearance.contrast?3:isRoot?2:1)/scale,opacity:inScale ? 1 : .7},group);
            const label=svg("text",{class:"note-label",x,y:y+4,fill:contrastInk(isRoot?noteColours.root:inScale?noteColours.scale:noteColours.other),"text-anchor":"middle","font-size":config.labels==="intervals" ? Math.max(10,labelSize*.7) : labelSize,"font-weight":700},group);
            label.textContent=config.labels==="none" ? "" : config.labels==="degrees" ? degree || "" : config.labels==="intervals" ? catalog.intervals[interval] : config.labels==="fingers" ? cell.fret===0 ? "O" : String((cell.fret-Math.max(1,config.fromFret)+4)%4+1) : cell.note;
            if(isRoot) { const rootLabel=svg("text",{x:x+noteRadius,y:y-noteRadius,fill:noteColours.root,"font-size":Math.min(10/scale,step*.3),"text-anchor":"middle"},group); rootLabel.textContent="R"; }
            group.addEventListener("click",()=>{
                text("lab-note-info",`${cell.note} · ${catalog.intervals[interval]} from ${names[root]} · suggested string/course ${count-cell.string}, fret ${cell.fret}${config.capo ? " above capo" : ""}${members.length?" · Pattern "+members.map(pos=>pos.number).join(" + "):""}${shared?" · shared position":""}. Pitch can occur at other positions.`);
                if(!isActive()) previewTone(cell.midi);
            });
            group.addEventListener("keydown",event=>{ if(event.key==="Enter" || event.key===" ") { event.preventDefault(); group.dispatchEvent(new MouseEvent("click",{bubbles:true})); } });
            nodes.push({group,cell,label,baseLabel:label.textContent,flags:-1});
        }
        const scaleName=config.scale==="custom" ? "Custom scale" : catalog.scales.find(item=>item.id===config.scale).name;
        text("lab-pattern-label",`${names[root]} · ${scaleName}`);
        text("lab-scale-explanation",`${names[root]} is the root (home note). ${scaleName} uses ${offsets.length} notes per octave: ${offsets.map(n=>names[(root+n)%12]).join(" · ")}. A position is one way to reach those notes in a small area of the neck. Changing position does not change the scale.`);
        text("lab-board-title",`${config.instrumentLabel} · ${config.tuningLabel}${config.capo ? ` · capo ${config.capo}` : ""}`);
    }
    function paint() {
        if(stopped) return;
        if($("board-panel").getClientRects().length===0) { requestAnimationFrame(paint); return; }
        drawBoard();
        const now=performance.now(),memory=session?.arcade?.memory;
        const target=currentTarget(now);
        if(isActive() && session.family==="recall" && now>=hintUntil) text("practice-prompt",session.countIn ? `Count in · ${session.countIn}` : "Play the next note from memory");
        const hiddenRecall=isActive() && session.family==="recall" && now>hintUntil;
        const showTarget=!hiddenRecall && (!memory||memory.preview||now<hintUntil);
        const required=targetCells(target),cue=$("lab-target-cue");
        if(cue){
            cue.hidden=!target&&!hiddenRecall;
            const locations=required.map(p=>`String ${config.courses.length-p.string} · ${p.fret===0?"OPEN":`fret ${p.fret}`}${config.capo&&p.fret?" above capo":""}`);
            const cueText=hiddenRecall||memory&&!showTarget ? "RECALL · use Hint to reveal the target" : !required.length ? "Choose your answer first, then follow the playing target" : `${demoIndex>=0?"LISTEN / WATCH":session?.countIn?"GET READY":"PLAY NOW"} · ${target.note||target.chord||""} · ${locations.join(" + ")}`;
            if(cue.textContent!==cueText)cue.textContent=cueText;
        }
        for(const node of nodes) {
            const identity=liveChordIdentity(now);
            const shownPitch=latestPitch?.display&&"note" in latestPitch.display?latestPitch.display.note:(latestPitch?.valid?latestPitch:null);
            const detected=now-latestPitchAt<750 && ((identity?.stable||identity?.tonesStable) ? identity.pitchClasses.includes(node.cell.midi%12) : shownPitch && node.cell.pitches.some(pitch=>Math.abs(shownPitch.midiFloat-pitch)<=.5));
            const selected=required.some(p=>p.string===node.cell.string&&p.fret===node.cell.fret);
            const flags=(detected ? 1:0)|(selected && showTarget ? 2:0)|(selected && demoIndex>=0 ? 4:0)|(hiddenRecall ? 8:0)|(detected && now<hitUntil ? 16:0);
            if(flags!==node.flags) {
                node.label.textContent=flags&2?node.cell.note:node.baseLabel;
                node.group.setAttribute("aria-current",flags&2?"step":"false");
                node.group.setAttribute("aria-label",`${flags&2?"PLAY NOW · ":""}${node.cell.note}, string ${config.courses.length-node.cell.string}, ${node.cell.fret===0?"OPEN":`fret ${node.cell.fret}`} above capo`);
                node.flags=flags; node.group.setAttribute("class","gts-fret-note"+(node.cell.fret===0?" open-note":"")+(flags&1?" detected":"")+(flags&2?" target":"")+(flags&4?" demo":"")+(flags&8?" recall":"")+(flags&16?" hit":"")); }
        }
        if(demo) tickDemo(now);
        requestAnimationFrame(paint);
    }
    async function prepareAudio() {
        if(!audio) audio=new (window.AudioContext || window.webkitAudioContext)();
        await audio.resume();
    }
    function tone(midi,when,duration) {
        if(!audio)return null;
        const voice=window.pigtsGuitarVoice.play(audio,midi,when,duration,snapshot?.appearance||{},snapshot?.detectorConfig?.reference||440);
        if(!voice)return null;
        if(demo)demo.voices.add(voice);
        voice.addEventListener("ended",()=>{demo?.voices.delete(voice);studyVoices.delete(voice);},{once:true});
        return voice;
    }
    async function previewTone(midi) { try { await prepareAudio(); tone(midi,audio.currentTime+.02); } catch { message("Audio preview isn't available on this device. You can still use the visual fretboard."); } }
    function stopDemo() {
        if(demo) for(const voice of demo.voices) { try { voice.stop(); } catch { /* already ended */ } }
        demo=null; demoIndex=-1; boardSignature=""; $("lab-demo-stop").hidden=true;
    }
    async function startDemo(options={}) {
        if(!model?.plan || isActive()) return;
        stopDemo();
        let audible=$("lab-demo-audio").checked;
        if(audible) { try { await prepareAudio(); } catch { audible=false; message("Showing the visual demonstration. Audio isn't available on this device."); } }
        const steps=model.plan.steps.slice(options.from||0,options.to||model.plan.steps.length);if(!steps.length)return;
        const countIn=options.countIn?4*60000/config.bpm:80;
        demo={steps,start:performance.now()+countIn,loop:!!options.loop,interval:60000/config.bpm/config.notesPerBeat/(options.speed||1),audioStart:audio ? audio.currentTime+countIn/1000 : 0,audible,next:0,voices:new Set()};
        if(options.audibleCount&&audio&&audible){
            for(let beat=0;beat<4;beat++){
                const source=audio.createOscillator(),gain=audio.createGain(),at=audio.currentTime+.02+beat*60/config.bpm;
                source.frequency.value=beat===0?1000:750;gain.gain.setValueAtTime(.08*(snapshot?.appearance?.previewVolume??65)/100,at);gain.gain.exponentialRampToValueAtTime(.00001,at+.045);source.connect(gain);gain.connect(audio.destination);demo.voices.add(source);
                source.addEventListener("ended",()=>{demo?.voices.delete(source);source.disconnect();gain.disconnect();},{once:true});source.start(at);source.stop(at+.05);
            }
        }
        $("lab-demo-stop").hidden=false;
        text("lab-note-info","Watch the suggested path. Demonstrations don't record progress; example audio plays on this browser's device.");
    }
    function tickDemo(now) {
        if(now<demo.start) {text("lab-note-info",`Get ready · ${Math.ceil((demo.start-now)/(60000/config.bpm))}`);return;}
        const index=Math.floor((now-demo.start)/demo.interval);
        if(index>=demo.steps.length&&demo.loop){demo.start+=demo.steps.length*demo.interval;demo.audioStart+=demo.steps.length*demo.interval/1000;demo.next=0;demoIndex=-1;return;}
        if(index>=demo.steps.length) { stopDemo(); text("lab-note-info","Demonstration complete. Choose Practice when you're ready."); return; }
        if(index!==demoIndex) { demoIndex=index; text("lab-note-info",`Demonstration · ${index+1}/${demo.steps.length} · ${demo.steps[index].prompt}`); }
        while(demo.audible && demo.next<=Math.min(index+1,demo.steps.length-1)) {
            const at=demo.audioStart+demo.next*demo.interval/1000;
            if(at>=audio.currentTime-.02) tone(demo.steps[demo.next].midi,Math.max(at,audio.currentTime),Math.max(.08,Math.min(1.6,demo.interval/1000*.85)));
            demo.next++;
        }
    }
    async function restoreClick() {
        if(clickTask) return clickTask;
        if(!clickOwned || bridge.standalone) return;
        clickTask=bridge.call("host/practice-click",{enabled:false}).then(()=>{ clickOwned=false; }).finally(()=>{ clickTask=null; });
        return clickTask;
    }
    async function setClick(bpm,click) {
        if(bridge.standalone) throw Error("Timed practice and the engine click are available when Pi-GTS is opened from Pi-MFX.");
        await bridge.call("host/practice-click",{enabled:true,bpm,click}); clickOwned=true;
    }
    async function start() {
        await restoreClick();
        tempoFailed=false; tempoRequest="";
        await apply();
        if(!model?.plan) throw Error(model?.planError || "Choose a playable pattern first.");
        stopDemo();
        try {
            if(config.mode==="timed" || config.click) await setClick(config.bpm,config.click);
            const result=await bridge.call("practice/start",{seed});
            takeSession(result.practice);
            changeTab("practice");
        } catch(error) { await restoreClick().catch(()=>{}); throw error; }
    }
    async function finish() { if(isActive()) await bridge.call("practice/stop",{id:session.id}); await restoreClick(); }
    function takeSession(next) {
        if(!next) return;
        if(next.profile && next.profile!==profile) return;
        if(next.id===session?.id && (next.revision<session.revision || (next.revision===session.revision && next.frame<session.frame))) {
            if(next.plan && !session.plan) session.plan=next.plan;
            return;
        }
        const changed=next.id!==session?.id;
        if(changed) { feedbackId=-1; finishedId=""; }
        const previousPlan=changed ? null : session?.plan;
        session={...next,plan:next.plan || previousPlan};
        if(session.plan && next.active && !["arcade","harmony","rhythm","repertoire","listening"].includes(session.kind)) { model={...model,plan:session.plan}; config=session.plan.settings; }
        if(next.feedbackId!==feedbackId) { feedbackId=next.feedbackId; if(next.feedbackKind==="hit") hitUntil=performance.now()+180; }
        updatePractice();
        if(!next.active && finishedId!==next.id) {
            finishedId=next.id;
            void restoreClick().catch(error=>message("Practice finished, but the previous click setting couldn't be restored: "+error.message));
            void refreshStats().catch(error=>message(error.message));
            void bridge.call("state").catch(()=>{});
        }
        if(next.active && next.awaitingTempo && !tempoFailed && tempoRequest!==`${next.id}:${next.round}:${next.bpm}`) {
            tempoRequest=`${next.id}:${next.round}:${next.bpm}`;
            void setClick(next.bpm,config.click).catch(error=>{ tempoFailed=true; message(error.message); updatePractice(); });
        }
        updateDisabled();
    }
    function updatePractice() {
        if(!session) return;
        const live=$("practice-live");
        if(["arcade","harmony","rhythm","repertoire","listening"].includes(session.kind)) {
            live.hidden=session.active;
            if(!session.active) {
                text("practice-prompt","Pick an exercise, then start");
                text("practice-feedback","Your practice settings are ready. Other training results are on their own pages.");
                text("practice-result","");
                $("practice-counters").replaceChildren(); $("practice-counters").dataset.value="";
                $("practice-progress").value=0;
            }
            return;
        }
        live.hidden=false;
        text("practice-round",`${session.simulated ? "SIMULATED · " : ""}ROUND ${session.round}/${session.rounds} · ${session.bpm} BPM`);
        const recall=session.family==="recall" && performance.now()>hintUntil;
        text("practice-prompt",session.active ? session.mode==="free" ? "Explore your pattern" : session.countIn ? `Count in · ${session.countIn}` : recall ? "Play the next note from memory" : session.target?.prompt || "Next round" : session.result?.completed ? "Session complete" : "Session finished");
        text("practice-feedback",session.awaitingTempo ? "Waiting for the engine tempo update — grading is paused" : session.feedback);
        live.dataset.feedback=session.feedbackKind;
        $("practice-progress").value=session.mode==="free" ? session.duration ? Math.min(1,session.elapsed/session.duration) : 0 : ((session.round-1)*session.steps+session.index)/(session.rounds*session.steps);
        const counters=$("practice-counters");
        const signature=JSON.stringify([session.correct,session.wrong,session.missed,session.ungraded,session.streak,Math.floor(session.elapsed)]);
        if(counters.dataset.value!==signature) {
            counters.dataset.value=signature; counters.replaceChildren();
            for(const [label,value] of [["correct",session.correct],["retry attempts",session.wrong],["missed targets",session.missed],["ungraded",session.ungraded],["streak",session.streak],["seconds",Math.floor(session.elapsed)]]) { const span=document.createElement("span"),strong=document.createElement("b"); strong.textContent=value; span.append(strong,document.createTextNode(label)); counters.append(span); }
        }
        $("lab-preview-badge").hidden=!session.simulated;
        $("practice-tempo-retry").hidden=!session.active || !session.awaitingTempo || !tempoFailed;
        $("practice-stop-top").hidden=!session.active;
        if(!session.active && session.result) {
            const result=session.result;
            text("practice-result",`${result.completed ? "Completed" : result.reason || "Stopped"} · ${result.seconds}s · ${result.correct} correct · ${result.wrong} retries · ${result.missed} missed · ${result.ungraded} ungraded${result.simulated ? " · preview only, not saved" : ""}${result.cleanBpm ? ` · clean tempo ${result.cleanBpm} BPM` : ""}`);
        }
    }
    async function refreshStats() {
        stats=await bridge.call("practice/progress");
        const totals=stats.totals || {},grid=$("practice-stats"); grid.replaceChildren();
        for(const [label,value] of [["sessions",totals.sessions || 0],["practice minutes",((totals.seconds || 0)/60).toFixed(1)],["active playing minutes",((totals.activeSeconds || 0)/60).toFixed(1)],["correct targets",totals.correct || 0],["best streak",totals.bestStreak || 0],["uncertain targets",totals.ungraded || 0]]) { const tile=document.createElement("div"),strong=document.createElement("strong"),span=document.createElement("span"); tile.className="stat-tile"; strong.textContent=value; span.textContent=label; tile.append(strong,span); grid.append(tile); }
        const comparable=totals.bySetup?.[model?.plan?.id];
        text("practice-stats-note",stats.error || `Only live practice is saved. Detailed history keeps 300 sessions; lifetime totals remain. Current exercise settings: ${comparable?.sessions || 0} sessions, ${comparable?.cleanBpm || "—"} clean BPM. Compare clean BPM within the same timed exercise settings.`);
        const skills=$("practice-skill-stats"); skills.replaceChildren();
        for(const [family,bucket] of Object.entries(totals.byFamily || {})) { const row=document.createElement("div"),title=document.createElement("span"),value=document.createElement("span"); row.className="skill-stat"; title.textContent=catalog.families.find(item=>item.id===family)?.name || family; value.textContent=`${bucket.sessions} sessions · ${bucket.cleanBpm || "—"} clean BPM`; row.append(title,value); skills.append(row); }
        const heat=$("practice-note-stats"); heat.replaceChildren();
        for(const [midi,bucket] of Object.entries(totals.byNote || {}).sort((a,b)=>Number(a[0])-Number(b[0]))) { const item=document.createElement("div"),small=document.createElement("small"); item.append(document.createTextNode(noteName(Number(midi)))); small.textContent=`${bucket.correct} correct / ${bucket.wrong} retry`; item.append(small); heat.append(item); }
        const history=$("practice-history"); history.replaceChildren();
        for(const result of (stats.recent || []).slice().reverse()) { const row=document.createElement("div"),left=document.createElement("div"),title=document.createElement("strong"),small=document.createElement("small"),right=document.createElement("span"); row.className="history-row"; title.textContent=result.title; small.textContent=`${new Date(result.created*1000).toLocaleString()} · ${result.mode} · ${result.settings.tuningLabel} · ${names[result.settings.root]}`; right.textContent=`${result.seconds}s · ${result.correct} correct · ${result.wrong} retries · ${result.ungraded} ungraded`; left.append(title,small); row.append(left,right); history.append(row); }
        if(!stats.recent?.length) { const empty=document.createElement("p"); empty.textContent="Your first live practice session will appear here."; history.append(empty); }
    }
    async function profileChanged(next) {
        stopStudyAudio();profile=next;
        stopDemo();
        await restoreClick().catch(error=>message("Couldn't restore the previous click setting: "+error.message));
        session=null; finishedId=""; boardSignature="";
        text("practice-result",""); text("practice-prompt","Pick an exercise, then start");
        text("practice-feedback","Your player settings and progress are ready.");
        config=snapshot.lab || catalog.defaults;
        family=config.family;
        await apply(false,config);
        await refreshStats();
    }
    async function init() {
        const result=await bridge.call("lab/catalog"); catalog=result.catalog; config=snapshot?.lab || result.lab; family=config.family;
        $("lab-root").replaceChildren(...names.map((name,index)=>new Option(name,index)));
        $("practice-interval").replaceChildren(...catalog.intervals.slice(1).map((name,index)=>new Option(name,index+1)),new Option("Octave",12));
        const symbols={threeNps:"3NPS",notes:"A ♯",positions:"◎",roots:"R",octaves:"8",scale:"↗",sequence:"123",intervals:"↔",chromatic:"1234",spider:"⋈",formula:"1 3 5",transfer:"C → D",recall:"?"};
        for(const item of catalog.families) { const button=document.createElement("button"),symbol=document.createElement("strong"); button.type="button"; button.dataset.family=item.id; symbol.textContent=symbols[item.id]; button.append(symbol,document.createTextNode(item.name)); button.setAttribute("aria-pressed",String(item.id===family)); button.addEventListener("click",()=>run(async()=>{ family=item.id; changeTab("practice");
                if(family==="threeNps"){
                    const intervals=config.scale==="custom"?config.customFormula:catalog.scales.find(s=>s.id===config.scale)?.intervals;
                    await apply(true,{family,connectPosition:false,...(intervals?.length===7?{}:{scale:"major",customFormula:[0,2,4,5,7,9,11]})});
                    const shape=model.positions.find(p=>p.id===config.scalePosition)||model.positions[0];
                    if(!shape)throw Error("This tuning/capo has no complete 3NPS shape. Lower the capo or choose another tuning.");
                    await apply(true,{family,scalePosition:shape.id,fromFret:shape.fromFret,toFret:shape.toFret,connectPosition:false});
                }else await apply(); })); $("lab-lessons").append(button); }
        const stop=document.createElement("button"); stop.id="practice-stop-top"; stop.type="button"; stop.textContent="Finish this session"; stop.className="secondary"; stop.hidden=true; stop.addEventListener("click",()=>run(finish)); $("practice-live").append(stop);
        for(const type of ["tuning","scale"]) {
            const remove=document.createElement("button"); remove.type="button"; remove.className="secondary"; remove.textContent=`Forget selected saved ${type}`;
            remove.addEventListener("click",()=>run(async()=>{
                const key=$(type==="tuning" ? "lab-tuning" : "lab-scale").value;
                const prefix=type==="tuning" ? "custom:" : "saved:";
                if(!key.startsWith(prefix)) throw Error(`Select one of your saved ${type}s first.`);
                const field=type==="tuning" ? "customTunings" : "customScales";
                await apply(true,{[field]:config[field].filter((_,index)=>index!==Number(key.split(":")[1]))});
            }));
            $(type==="tuning" ? "lab-save-tuning" : "lab-save-scale").after(remove);
        }
        tunings.set("standard",{courses:[[40],[45],[50],[55],[59],[64]],instrumentLabel:"6-string guitar",tuningLabel:"Standard"});
        try { for(const instrument of await bridge.getTunings()) for(const preset of instrument.presets || []) tunings.set(`${instrument.id}:${preset.id}`,{courses:preset.courses.map(course=>course.map(bridge.noteMidi)),instrumentLabel:instrument.label,tuningLabel:preset.label}); } catch { /* custom/standard tuning remains available offline */ }
        profile=snapshot?.activeProfile || ""; fill(); await apply(false,config);
        initialized=true;
        tab=window.pigtsPages.current()==="lab" ? "board" : window.pigtsPages.current();
        updateDisabled();
        if(tab==="progress") void refreshStats().catch(error=>message(error.message));
        if(snapshot?.practice) takeSession(snapshot.practice);
        requestAnimationFrame(paint);
    }
    for(const id of Object.keys(controls)) $(id).addEventListener("change",schedule);
    for(const id of ["lab-tuning","practice-click","practice-ladder"]) $(id).addEventListener("change",schedule);
    for(const item of ["board","practice","progress","arcade"]) $("tab-"+item).addEventListener("click",()=>changeTab(item));
    $("practice-start").addEventListener("click",()=>run(start)); $("practice-stop").addEventListener("click",()=>run(finish));
    $("practice-refresh").addEventListener("click",()=>run(refreshStats));
    $("practice-shuffle").addEventListener("click",()=>run(async()=>{ seed=Math.floor(Math.random()*2147483647); await apply(); }));
    $("practice-tempo-retry").addEventListener("click",()=>run(async()=>{ await setClick(session.bpm,config.click); tempoFailed=false; }));
    $("lab-demo").addEventListener("click",()=>{ void startDemo(); }); $("lab-demo-stop").addEventListener("click",stopDemo);
    $("lab-chord-finder").addEventListener("click",()=>run(async()=>{
        if(isActive())throw Error("Finish the current run before changing the detector.");
        if(!snapshot?.diagnostics?.nativeAvailable)throw Error("Live chord recognition needs the Pi-GTS detector on the Pi. Update Pi-GTS in Pi-MFX Settings → Extensions, then reconnect.");
        await bridge.call("detection/config",{mode:snapshot?.detectorConfig?.mode==="chord"?"pitch":"chord"});
    }));
    $("lab-hint").addEventListener("click",()=>run(async()=>{ if(isActive()) await bridge.call("practice/hint",{id:session.id}); hintUntil=performance.now()+4000; if(session) updatePractice(); text("lab-note-info","Hint: the bright filled note, bold ring and arrow mark a suggested position. Matching pitch is accepted at other positions."); }));
    $("lab-manage-player").addEventListener("click",()=>{ window.pigtsPages.go("settings"); $("connection-tools").open=true; $("profiles").scrollIntoView({block:"center"}); $("profiles").focus(); });
    $("lab-use-host").addEventListener("click",()=>run(async()=>{ const tuning=await bridge.readHostTuning(); await apply(true,{courses:tuning.courses,instrumentLabel:tuning.instrumentLabel,tuningLabel:tuning.tuningLabel,capo:tuning.capo,strings:[],fromFret:0,toFret:Math.min(12,config.frets-tuning.capo)}); }));
    $("lab-whole").addEventListener("click",()=>run(()=>apply(true,{fromFret:0,toFret:config.frets-config.capo,strings:[]})));
    $("lab-box").addEventListener("click",()=>run(()=>apply(true,{toFret:Math.min(config.frets-config.capo,config.fromFret+4),strings:[]})));
    $("lab-single").addEventListener("click",()=>run(()=>apply(true,{fromFret:0,toFret:config.frets-config.capo,strings:[config.strings[0] || 0]})));
    for(const [id,direction] of [["lab-shift-left",-1],["lab-shift-right",1]]) $(id).addEventListener("click",()=>run(()=>{ const span=config.toFret-config.fromFret,from=Math.max(0,Math.min(config.frets-config.capo-span,config.fromFret+direction*4)); return apply(true,{fromFret:from,toFret:from+span}); }));
    $("lab-save-tuning").addEventListener("click",()=>run(async()=>{
        const name=$("lab-tuning-name").value.trim(); if(!name) throw Error("Name your custom tuning first.");
        const courses=$("lab-tuning-notes").value.trim().split(/[\s,]+/).map(course=>course.split("/").map(bridge.noteMidi));
        const list=config.customTunings.filter(item=>item.name!==name); list.push({name,courses});
        await apply(true,{courses,instrumentLabel:`${courses.length}-course custom instrument`,tuningLabel:name,strings:[],customTunings:list});
    }));
    $("lab-save-scale").addEventListener("click",()=>run(async()=>{
        const name=$("lab-scale-name").value.trim(); if(!name) throw Error("Name your custom scale first.");
        const intervals=$("lab-formula").value.trim().split(/[\s,]+/).map(Number);
        if(intervals.some(value=>!Number.isInteger(value))) throw Error("Use whole-number semitone offsets, such as 0 2 3 5 7 8 10.");
        const list=config.customScales.filter(item=>item.name!==name); list.push({name,intervals});
        await apply(true,{scale:"custom",customFormula:intervals,customScales:list});
    }));
    for(const id of ["lab-tuning-name","lab-tuning-notes","lab-scale-name","lab-formula","practice-permutation"]) $(id).addEventListener("click",()=>{
        if(!bridge.onScreenKeyboard()) return;
        void run(async()=>{ const value=await bridge.call("keyboard",{label:$(id).closest("label").textContent,value:$(id).value}); if(value.value!==null) $(id).value=value.value; });
    });
    window.addEventListener("pigts:state",event=>{
        snapshot=event.detail;
        if(observedMode!==snapshot.detectorConfig?.mode){observedMode=snapshot.detectorConfig?.mode;lastChordDisplay=null;lastChordStableAt=0;}
        if(observedGuitar!==snapshot.activeGuitar){observedGuitar=snapshot.activeGuitar;generation++;clearTimeout(debounce);stopDemo();latestPitch=null;lastChordDisplay=null;lastChordStableAt=0;observedLab="";}
        const labChanged=!!snapshot.lab&&JSON.stringify(snapshot.lab)!==observedLab;if(!busy)observedLab=JSON.stringify(snapshot.lab);
        if(sessionBoot && snapshot.bootId!==sessionBoot) {
            streamSequence=0;latestPitch=null;latestPitchAt=0;session=null; stopDemo();
            $("practice-live").hidden=false;
            text("practice-prompt","The training service restarted — start a fresh session");
            void restoreClick().catch(error=>message(error.message));
            updateDisabled();
        }
        sessionBoot=snapshot.bootId;
        const player=snapshot.profiles.find(item=>item.id===snapshot.activeProfile);
        text("lab-player-label",player ? `${player.name} · progress saved on your Pi` : "Choose a player to save progress");
        if(snapshot.practiceSaveError) message(snapshot.practiceSaveError);
        if(!initialized) return;
        if(profile!==snapshot.activeProfile) void profileChanged(snapshot.activeProfile).catch(error=>message(error.message));
        else if(!busy&&!isActive()&&labChanged&&snapshot.lab&&!same(snapshot.lab,config)) {
            config=snapshot.lab;
            void run(()=>apply(false,config));
        }
        else if(snapshot.practice && (!session || !session.active || snapshot.practice.id===session.id)) takeSession(snapshot.practice);
    });
    window.addEventListener("pigts:practice",event=>{
        const value=event.detail;
        if(value.practice?.kind==="studies"&&!value.practice.active)stopStudyAudio();
        if(value.bootId!==sessionBoot) { sessionBoot=value.bootId; streamSequence=0; }
        if(value.sequence<=streamSequence) return;
        streamSequence=value.sequence;
        if(value.practice && initialized) takeSession(value.practice);
    });
    window.addEventListener("pigts:live",event=>{
        latestPitch=event.detail.detection;latestPitchAt=performance.now();
        const identity=latestPitch?.chord?.identification;
        if(identity?.stable&&latestPitch.rms>=(snapshot?.detectorConfig?.gate||.0025)){lastChordDisplay=identity;lastChordStableAt=latestPitchAt;}
        if(!latestPitch?.rms){lastChordDisplay=null;lastChordStableAt=0;}
        const line=$("lab-chord-result"),mode=snapshot?.detectorConfig?.mode;
        line.hidden=!(mode==="chord"||isActive()&&currentTarget()?.targetKind==="chord");
        if(!line.hidden)text("lab-chord-result","Experimental · "+window.pigtsChordText(liveChordIdentity()||{status:"candidate"}));
    });
    document.addEventListener("visibilitychange",()=>{ if(document.hidden) {stopDemo();stopStudyAudio();} });
    window.addEventListener("pagehide",()=>{ stopped=true; stopDemo();stopStudyAudio(); if(session?.active) bridge.call("practice/stop",{id:session.id}).catch(()=>{}); void restoreClick().catch(()=>{}); if(audio) audio.close(); });
    window.addEventListener("pigts:arcade-busy",event=>{ arcadePending=event.detail; updateDisabled(); });
    window.addEventListener("pigts:arcade-hint",()=>{ hintUntil=performance.now()+5000; });
    window.pigtsLabBridge={getModel:()=>model,configure:async patch=>{if(isActive())throw Error("Finish the current run first");await apply(true,patch);},demonstrate:startDemo,stopDemo,openArcade:()=>changeTab("arcade"), prepare:async()=>{ await restoreClick(); await apply(); },
        clock:setClick, restoreClock:restoreClick, getConfig:()=>config,stopStudyAudio,prepareStudyAudio:prepareAudio,hearStudy:async notes=>{stopStudyAudio();await prepareAudio();notes.forEach((midi,i)=>{const voice=tone(midi,audio.currentTime+.02+i*.42,.33);if(voice)studyVoices.add(voice);});},learnPentatonic:()=>run(async()=>{
        if(!initialized)throw Error("The training catalog is still loading. Try again in a moment.");
        await apply(true,{root:0,scale:"majorPentatonic",scalePosition:"",strings:[],family:"scale",mode:"wait",click:false,octaves:1});
        const p=model.positions.find(p=>p.number===1)||model.positions[0];
        if(p)await apply(true,{scalePosition:p.id,fromFret:p.fromFret,toFret:p.toFret});
        changeTab("board");const guide=document.querySelector(".fretboard-guide");guide.open=true;guide.closest(".training-options").open=true;
    })};
    $("lab-position").addEventListener("change",()=>run(async()=>{const id=$("lab-position").value;const p=model.positions.find(p=>p.id===id);const next=config.connectPosition&&p?model.positions[model.positions.indexOf(p)+1]:null;await apply(true,{scalePosition:id,connectPosition:!!next,...(p?{fromFret:p.fromFret,toFret:Math.max(p.toFret,next?.toFret||0)}:{})});}));
    $("lab-connect").addEventListener("change",()=>run(async()=>{const p=model.positions.find(p=>p.id===config.scalePosition),next=$("lab-connect").checked&&p?model.positions[model.positions.indexOf(p)+1]:null;await apply(true,{connectPosition:$("lab-connect").checked,...(p?{fromFret:p.fromFret,toFret:Math.max(p.toFret,next?.toFret||0)}:{})});}));
    $("lab-view").addEventListener("change",()=>{boardView=$("lab-view").value;boardSignature="";});
    window.addEventListener("pigts:appearance",()=>{boardSignature="";});
    window.addEventListener("pigts:layout",()=>{boardSignature="";});
    $("lab-overlays").addEventListener("change",()=>{boardSignature="";});
    $("lab-position-practice").addEventListener("click",()=>run(async()=>{await apply(true,{family:config.family==="threeNps"&&!config.connectPosition?"threeNps":"scale",mode:"wait",click:false,octaves:1});changeTab("practice");}));
    void init().catch(error=>message(error.message));
})();
