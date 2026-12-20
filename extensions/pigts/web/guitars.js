/* Named guitar working copies stay on the Pi, independently for each player. */
(() => {
    "use strict";
    const bridge=window.pigtsSetupBridge,pages=window.pigtsPages;
    let snapshot=bridge.getState(),busy=false,signature="";
    const card=document.createElement("section");card.className="card";
    card.innerHTML=`<span class="eyebrow">YOUR INSTRUMENTS</span><h2>Saved guitar setups</h2>
      <p>Each guitar keeps its tuning, input checks and training examples. The last guitar used loads automatically for this player.</p>
      <label>Guitar setup<select id="guitar-setup"></select></label><label>Guitar name<input id="guitar-name" type="text" maxlength="64" placeholder="e.g. Strat · bridge pickup"></label>
      <div class="actions"><button id="guitar-add">Add new guitar</button><button id="guitar-rename" class="secondary">Rename selected guitar</button></div>
      <p>New guitars start without training examples. Pick the guitar first, then run guided input setup and calibration. Switching guitars keeps your existing training.</p><p id="guitar-message" role="status" aria-live="polite"></p>`;
    pages.page("settings").prepend(card);
    const $=id=>document.getElementById(id),quickLabel=document.createElement("label"),quick=document.createElement("select");quickLabel.className="guitar-quick-choice";quickLabel.append("Guitar ",quick);quick.setAttribute("aria-label","Current guitar setup");document.querySelector(".gts-navigation").append(quickLabel);
    const quickNotice=document.createElement("span");quickNotice.setAttribute("role","status");quickLabel.after(quickNotice);
    const selectors=[$("guitar-setup"),quick];
    function render(){
        const rows=snapshot?.guitarSetups||[],key=JSON.stringify(rows);
        if(key!==signature){signature=key;for(const select of selectors)select.replaceChildren(...rows.map(r=>new Option(r.name+(r.trained?" · trained":""),r.id)));}
        const locked=busy||!!snapshot?.practice?.active||!!snapshot?.setup||!!snapshot?.instrumentCalibration;
        for(const select of selectors){select.value=snapshot?.activeGuitar||"";select.disabled=locked||!rows.length;}
        for(const id of ["guitar-name","guitar-add","guitar-rename"])$(id).disabled=locked||!snapshot?.activeProfile;
        $("guitar-name").readOnly=bridge.onScreenKeyboard();
    }
    async function run(command,payload){
        if(busy)return;busy=true;$("guitar-message").textContent="";quickNotice.textContent="";render();
        try{await bridge.call(command,payload);$("guitar-message").textContent=command==="guitar/create"?"New guitar selected. Run setup and training when ready.":"Guitar setup saved and selected.";$("guitar-name").value="";}
        catch(e){$("guitar-message").textContent=e.message;quickNotice.textContent=e.message;}
        finally{busy=false;render();}
    }
    for(const select of selectors)select.onchange=()=>run("guitar/select",{id:select.value});
    $("guitar-add").onclick=()=>run("guitar/create",{name:$("guitar-name").value});
    $("guitar-rename").onclick=()=>run("guitar/rename",{name:$("guitar-name").value});
    $("guitar-name").onclick=async()=>{if(!bridge.onScreenKeyboard()||busy)return;try{const r=await bridge.call("keyboard",{label:"Guitar setup name",value:$("guitar-name").value});if(r.value!==null)$("guitar-name").value=String(r.value).slice(0,64);}catch(e){$("guitar-message").textContent=e.message;}};
    window.addEventListener("pigts:state",e=>{snapshot=e.detail;render();});
    window.addEventListener("pigts:practice",e=>{snapshot={...snapshot,practice:e.detail.practice};render();});
    window.addEventListener("pigts:instrument",e=>{snapshot={...snapshot,instrumentCalibration:e.detail};render();});
    render();
})();
