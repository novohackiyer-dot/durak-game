const fs = require("fs");
const path = "/Users/" + require("os").userInfo().username + "/durak-game/index.html";
let html = fs.readFileSync(path, "utf8");

if (!html.includes('id="durak-custom-setup"')) {
  const setupBlock = `
<div id="durak-custom-setup" style="margin:8px;padding:12px;border-radius:14px;background:#2f5578;color:#fff;font-size:12px;box-shadow:0 4px 14px rgba(0,0,0,0.25);">
  <div style="display:flex;justify-content:space-between;align-items:center;font-weight:800;font-size:14px;margin-bottom:6px;">
    <span>Ваша ставка:</span>
    <span id="setup-stake-value">100</span>
  </div>
  <input id="setup-stake-slider" type="range" min="0" max="5" step="1" value="0" style="width:100%;accent-color:#fff;cursor:pointer;">
  <div style="display:flex;justify-content:space-between;font-size:10px;opacity:0.85;margin-bottom:10px;">
    <span>100</span><span>1K</span><span>10K</span><span>100K</span><span>1M</span><span>10M</span>
  </div>

  <div style="text-align:center;font-weight:800;margin-bottom:5px;">Игроки</div>
  <div id="setup-players-group" style="display:flex;background:rgba(15,29,43,0.45);border-radius:12px;padding:3px;gap:4px;margin-bottom:10px;"></div>

  <div style="display:flex;gap:10px;margin-bottom:10px;">
    <div style="flex:1;">
      <div style="text-align:center;font-weight:800;margin-bottom:5px;">Колода</div>
      <div id="setup-deck-group" style="display:flex;background:rgba(15,29,43,0.45);border-radius:12px;padding:3px;gap:4px;"></div>
    </div>
    <div style="flex:1;">
      <div style="text-align:center;font-weight:800;margin-bottom:5px;">Скорость</div>
      <div id="setup-speed-group" style="display:flex;background:rgba(15,29,43,0.45);border-radius:12px;padding:3px;gap:4px;"></div>
    </div>
  </div>

  <div style="text-align:center;font-weight:800;margin-bottom:6px;">Режимы игры</div>
  <div id="setup-modes-grid" style="display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:10px;"></div>

  <label style="display:flex;align-items:center;gap:8px;font-weight:800;cursor:pointer;">
    <input id="setup-private-check" type="checkbox" style="width:16px;height:16px;">
    <span>Приватная игра</span>
  </label>
</div>

<script>
(function () {
  const stakeSteps = [100, 1000, 10000, 100000, 1000000, 10000000];
  const modesList = [
    "подкидной", "соседи", "с шулерами", "классика",
    "переводной", "все", "честная игра", "ничья"
  ];

  const cfg = {
    stake: 100,
    maxPlayers: 2,
    deckSize: 36,
    speed: 1,
    modes: ["подкидной"],
    isPrivate: false
  };

  function pushSettings() {
    if (typeof send === "function") {
      send({
        type: "set_settings",
        stake: cfg.stake,
        maxPlayers: cfg.maxPlayers,
        deckSize: cfg.deckSize,
        speed: cfg.speed,
        modes: cfg.modes,
        mode: cfg.modes.includes("переводной") ? "pass" : "throw",
        isPrivate: cfg.isPrivate
      });
    }
    if (typeof updatePotAndStakeUI === "function") {
      updatePotAndStakeUI();
    }
  }

  function mountSetup() {
    const host = document.getElementById("game-screen") || document.body;
    if (!host || document.getElementById("durak-custom-setup")) return;

    const container = document.createElement("div");
    container.innerHTML = \`${setupBlock.replace(/`/g, "\\`")}\`;
    const box = container.querySelector("#durak-custom-setup");
    const scriptTag = container.querySelector("script");
    if (box) host.prepend(box);

    const slider = document.getElementById("setup-stake-slider");
    const stakeVal = document.getElementById("setup-stake-value");
    if (slider && stakeVal) {
      slider.addEventListener("input", () => {
        const val = stakeSteps[Number(slider.value)] || 100;
        cfg.stake = val;
        stakeVal.textContent = val.toLocaleString("ru-RU");
        pushSettings();
      });
    }

    const playersGroup = document.getElementById("setup-players-group");
    if (playersGroup) {
      [2, 3, 4, 5, 6].forEach((num) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = num === cfg.maxPlayers ? num + " ✓" : String(num);
        btn.style.cssText = "flex:1;padding:6px 4px;border:none;border-radius:9px;font-weight:800;cursor:pointer;background:" + (num === cfg.maxPlayers ? "#fff" : "transparent") + ";color:" + (num === cfg.maxPlayers ? "#c93b2b" : "#fff") + ";";
        btn.onclick = () => {
          cfg.maxPlayers = num;
          [...playersGroup.children].forEach((el, idx) => {
            const v = [2, 3, 4, 5, 6][idx];
            const active = v === num;
            el.textContent = active ? v + " ✓" : String(v);
            el.style.background = active ? "#fff" : "transparent";
            el.style.color = active ? "#c93b2b" : "#fff";
          });
          pushSettings();
        };
        playersGroup.appendChild(btn);
      });
    }

    const deckGroup = document.getElementById("setup-deck-group");
    if (deckGroup) {
      [24, 36, 52].forEach((d) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = d === cfg.deckSize ? d + " ✓" : String(d);
        btn.style.cssText = "flex:1;padding:6px 4px;border:none;border-radius:9px;font-weight:800;cursor:pointer;background:" + (d === cfg.deckSize ? "#fff" : "transparent") + ";color:" + (d === cfg.deckSize ? "#c93b2b" : "#fff") + ";";
        btn.onclick = () => {
          cfg.deckSize = d;
          [...deckGroup.children].forEach((el, idx) => {
            const v = [24, 36, 52][idx];
            const active = v === d;
            el.textContent = active ? v + " ✓" : String(v);
            el.style.background = active ? "#fff" : "transparent";
            el.style.color = active ? "#c93b2b" : "#fff";
          });
          pushSettings();
        };
        deckGroup.appendChild(btn);
      });
    }

    const speedGroup = document.getElementById("setup-speed-group");
    if (speedGroup) {
      [{ label: "▶", val: 1 }, { label: "▶▶", val: 2 }].forEach((sp) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = sp.val === cfg.speed ? sp.label + " ✓" : sp.label;
        btn.style.cssText = "flex:1;padding:6px 4px;border:none;border-radius:9px;font-weight:800;cursor:pointer;background:" + (sp.val === cfg.speed ? "#fff" : "transparent") + ";color:" + (sp.val === cfg.speed ? "#c93b2b" : "#fff") + ";";
        btn.onclick = () => {
          cfg.speed = sp.val;
          [...speedGroup.children].forEach((el, idx) => {
            const v = idx === 0 ? 1 : 2;
            const lbl = idx === 0 ? "▶" : "▶▶";
            const active = v === sp.val;
            el.textContent = active ? lbl + " ✓" : lbl;
            el.style.background = active ? "#fff" : "transparent";
            el.style.color = active ? "#c93b2b" : "#fff";
          });
          pushSettings();
        };
        speedGroup.appendChild(btn);
      });
    }

    const modesGrid = document.getElementById("setup-modes-grid");
    if (modesGrid) {
      modesList.forEach((m) => {
        const btn = document.createElement("button");
        btn.type = "button";
        const isActive = cfg.modes.includes(m);
        btn.textContent = m;
        btn.style.cssText = "position:relative;padding:8px 4px;border-radius:10px;border:1px solid rgba(255,255,255,0.25);font-size:10px;font-weight:800;cursor:pointer;background:" + (isActive ? "#fff" : "rgba(255,255,255,0.14)") + ";color:" + (isActive ? "#1c2d3d" : "#fff") + ";";
        btn.onclick = () => {
          const idx = cfg.modes.indexOf(m);
          if (idx >= 0) {
            if (cfg.modes.length > 1) cfg.modes.splice(idx, 1);
          } else {
            cfg.modes.push(m);
          }
          const activeNow = cfg.modes.includes(m);
          btn.style.background = activeNow ? "#fff" : "rgba(255,255,255,0.14)";
          btn.style.color = activeNow ? "#1c2d3d" : "#fff";
          pushSettings();
        };
        modesGrid.appendChild(btn);
      });
    }

    const privCheck = document.getElementById("setup-private-check");
    if (privCheck) {
      privCheck.addEventListener("change", (e) => {
        cfg.isPrivate = !!e.target.checked;
        pushSettings();
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountSetup);
  } else {
    mountSetup();
  }
})();
</script>`;

  html = html.replace("</body>", setupBlock + "\n</body>");
  fs.writeFileSync(path, html, "utf8");
  console.log("UI_SETUP_ADDED");
} else {
  console.log("UI_SETUP_ALREADY_EXISTS");
}
