const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const BALANCES_FILE = path.join(__dirname, "balances.json");
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const STAR_PACKAGES = { 10: 10, 50: 50, 100: 100, 250: 250 };

let economyDb = { users: {}, platformFeeBalance: 0, processedCharges: {} };
try {
  if (fs.existsSync(BALANCES_FILE)) {
    const parsed = JSON.parse(fs.readFileSync(BALANCES_FILE, "utf8"));
    economyDb = {
      users: parsed.users || {},
      platformFeeBalance: Number(parsed.platformFeeBalance) || 0,
      processedCharges: parsed.processedCharges || {}
    };
  }
} catch (err) {
  console.error("Ошибка чтения balances.json:", err.message);
}

function saveEconomy() {
  const tmpFile = BALANCES_FILE + ".tmp";
  fs.writeFileSync(tmpFile, JSON.stringify(economyDb, null, 2), "utf8");
  fs.renameSync(tmpFile, BALANCES_FILE);
}

function getUserBalance(userKey, defaultCoins = 1000) {
  if (!userKey) return defaultCoins;
  if (typeof economyDb.users[userKey] !== "number") {
    economyDb.users[userKey] = defaultCoins;
    saveEconomy();
  }
  return economyDb.users[userKey];
}

function setUserBalance(userKey, amount) {
  if (!userKey) return;
  economyDb.users[userKey] = Math.max(0, Math.floor(amount));
  saveEconomy();
}

function verifyTelegramInitData(initData) {
  if (!initData || !BOT_TOKEN) return null;
  try {
    const params = new URLSearchParams(initData);
    const hash = params.get("hash");
    if (!hash) return null;
    params.delete("hash");
    const checkString = Array.from(params.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => k + "=" + v)
      .join("\n");
    const secretKey = crypto.createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
    const computedHash = crypto.createHmac("sha256", secretKey).update(checkString).digest("hex");
    if (computedHash !== hash) return null;
    const userRaw = params.get("user");
    return userRaw ? JSON.parse(userRaw) : null;
  } catch (_) {
    return null;
  }
}

async function tgApiCall(method, body) {
  if (!BOT_TOKEN) throw new Error("BOT_TOKEN не задан на сервере");
  const resp = await fetch("https://api.telegram.org/bot" + BOT_TOKEN + "/" + method, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return resp.json();
}


const SUITS = ['hearts', 'diamonds', 'clubs', 'spades'];
const RANKS = [6, 7, 8, 9, 10, 11, 12, 13, 14]; // 36 cards

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8'
};

function createDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({ suit, rank, id: `${rank}_${suit}_${Math.random().toString(36).slice(2,6)}` });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

function canBeat(attackCard, defendCard, trumpSuit) {
  if (defendCard.suit === attackCard.suit) {
    return defendCard.rank > attackCard.rank;
  }
  return defendCard.suit === trumpSuit && attackCard.suit !== trumpSuit;
}

const rooms = {};

function findOrCreatePublicRoom(maxPlayers) {
  for (const code in rooms) {
    const r = rooms[code];
    if (!r.isPrivate && r.status === 'waiting' && r.players.length < r.settings.maxPlayers) {
      if (r.settings.maxPlayers === maxPlayers) {
        return r;
      }
    }
  }
  const code = 'PUB_' + Math.random().toString(36).substring(2, 6).toUpperCase();
  rooms[code] = {
    code,
    isPrivate: false,
    settings: { mode: 'podkidnoy', deckSize: 36, maxPlayers: maxPlayers || 2, stake: 100 },
    players: [],
    deck: [],
    trumpCard: null,
    trumpSuit: null,
    table: [],
    status: 'waiting',
    attackerIdx: 0,
    defenderIdx: 1,
    winner: null,
    durak: null,
    turnTimer: null,
    timeLeft: 30
  };
  return rooms[code];
}

function createPrivateRoom(maxPlayers, stake, mode) {
  const code = Math.random().toString(36).substring(2, 6).toUpperCase();
  rooms[code] = {
    code,
    isPrivate: true,
    settings: { mode: mode || 'podkidnoy', deckSize: 36, maxPlayers: maxPlayers || 2, stake: stake || 100 },
    players: [],
    deck: [],
    trumpCard: null,
    trumpSuit: null,
    table: [],
    status: 'waiting',
    attackerIdx: 0,
    defenderIdx: 1,
    winner: null,
    durak: null,
    turnTimer: null,
    timeLeft: 30
  };
  return rooms[code];
}

function nextIndex(room, idx) {
  if (room.players.length === 0) return 0;
  return (idx + 1) % room.players.length;
}

function stopTimer(room) {
  if (room.turnTimer) {
    clearInterval(room.turnTimer);
    room.turnTimer = null;
  }
  if (room.botTimeout) {
    clearTimeout(room.botTimeout);
    room.botTimeout = null;
  }
}

const BOT_NAMES = ['Бот Валера', 'Бот Серёга', 'Бот Николаич', 'Бот Игнат', 'Бот Петро', 'Бот Федор'];

function getUniqueBotName(room) {
  const existingNames = new Set(room.players.map(p => p.name));
  for (const name of BOT_NAMES) {
    if (!existingNames.has(name)) return name;
  }
  return 'Бот ' + Math.floor(Math.random() * 100);
}

function chooseBotAttackCard(bot, trumpSuit) {
  if (!bot.hand || bot.hand.length === 0) return null;
  const nonTrumps = bot.hand.filter(c => c.suit !== trumpSuit);
  const trumps = bot.hand.filter(c => c.suit === trumpSuit);
  if (nonTrumps.length > 0) {
    nonTrumps.sort((a, b) => a.rank - b.rank);
    return nonTrumps[0];
  }
  if (trumps.length > 0) {
    trumps.sort((a, b) => a.rank - b.rank);
    return trumps[0];
  }
  return bot.hand[0];
}

function chooseBotThrowInCard(bot, table, trumpSuit) {
  const ranksOnTable = new Set();
  table.forEach(item => {
    ranksOnTable.add(item.attack.rank);
    if (item.defend) ranksOnTable.add(item.defend.rank);
  });
  const matching = bot.hand.filter(c => ranksOnTable.has(c.rank));
  if (matching.length === 0) return null;
  const nonTrumps = matching.filter(c => c.suit !== trumpSuit);
  if (nonTrumps.length > 0) {
    nonTrumps.sort((a, b) => a.rank - b.rank);
    return nonTrumps[0];
  }
  matching.sort((a, b) => a.rank - b.rank);
  return matching[0];
}

function chooseBotDefenseCard(bot, attackCard, trumpSuit) {
  const validCards = bot.hand.filter(c => canBeat(attackCard, c, trumpSuit));
  if (validCards.length === 0) return null;
  const nonTrumps = validCards.filter(c => c.suit !== trumpSuit);
  const trumps = validCards.filter(c => c.suit === trumpSuit);
  nonTrumps.sort((a, b) => a.rank - b.rank);
  trumps.sort((a, b) => a.rank - b.rank);
  if (nonTrumps.length > 0) return nonTrumps[0];
  return trumps[0];
}

function chooseBotTransferCard(bot, room) {
  if (room.table.length === 0) return null;
  const baseRank = room.table[0].attack.rank;
  const sameRankCards = bot.hand.filter(c => c.rank === baseRank);
  if (sameRankCards.length === 0) return null;
  const nonTrumps = sameRankCards.filter(c => c.suit !== room.trumpSuit);
  if (nonTrumps.length > 0) {
    nonTrumps.sort((a, b) => a.rank - b.rank);
    return nonTrumps[0];
  }
  sameRankCards.sort((a, b) => a.rank - b.rank);
  return sameRankCards[0];
}

function processBotTurn(room) {
  if (!room || room.status !== "playing") return;
  if (room.botTimeout) {
    clearTimeout(room.botTimeout);
    room.botTimeout = null;
  }

  const attacker = room.players[room.attackerIdx];
  const defender = room.players[room.defenderIdx];

  const needBotAttack = attacker && attacker.isBot && room.table.length === 0;
  const needBotDefend = defender && defender.isBot && room.table.some(item => !item.defend);
  const needBotBito = attacker && attacker.isBot && room.table.length > 0 && room.table.every(item => item.defend);

  if (!needBotAttack && !needBotDefend && !needBotBito) return;

  room.botTimeout = setTimeout(() => {
    room.botTimeout = null;
    if (!room || room.status !== "playing") return;

    const curAttacker = room.players[room.attackerIdx];
    const curDefender = room.players[room.defenderIdx];

    // 1. Атака бота с пустого стола
    if (curAttacker && curAttacker.isBot && room.table.length === 0) {
      const card = typeof chooseBotAttackCard === "function"
        ? chooseBotAttackCard(curAttacker, room.trumpSuit)
        : curAttacker.hand[0];
      if (card) {
        const idx = curAttacker.hand.findIndex(c => c.id === card.id);
        if (idx !== -1) {
          curAttacker.hand.splice(idx, 1);
          room.table.push({ attack: card, defend: null });
          if (typeof startTimer === "function") startTimer(room);
          if (typeof sendState === "function") sendState(room);
          processBotTurn(room);
          return;
        }
      }
      if (typeof finishTurn === "function") finishTurn(room, false);
      return;
    }

    // 2. Защита бота: бьём непокрытую карту или забираем карты со стола
    if (curDefender && curDefender.isBot && room.table.some(item => !item.defend)) {
      const unbeatenItem = room.table.find(item => !item.defend);
      const defCard = unbeatenItem && typeof chooseBotDefenseCard === "function"
        ? chooseBotDefenseCard(curDefender, unbeatenItem.attack, room.trumpSuit)
        : null;

      if (defCard) {
        const idx = curDefender.hand.findIndex(c => c.id === defCard.id);
        if (idx !== -1) {
          curDefender.hand.splice(idx, 1);
          unbeatenItem.defend = defCard;
          if (typeof startTimer === "function") startTimer(room);
          if (typeof sendState === "function") sendState(room);
          processBotTurn(room);
          return;
        }
      }

      if (typeof takeCards === "function") {
        takeCards(room, room.defenderIdx);
      }
      return;
    }

    // 3. Все карты отбиты — бот завершает раунд ("БИТО")
    if (curAttacker && curAttacker.isBot && room.table.length > 0 && room.table.every(item => item.defend)) {
      if (typeof finishTurn === "function") {
        finishTurn(room, false);
      }
    }
  }, 550);
}
function startTimer(room) {
  stopTimer(room);
  room.timeLeft = 30;
  room.turnTimer = setInterval(() => {
    room.timeLeft--;
    if (room.timeLeft <= 0) {
      handleTimeout(room);
    }
    broadcastTimer(room);
  }, 1000);
}

function broadcastTimer(room) {
  const payload = JSON.stringify({ type: 'timer', timeLeft: room.timeLeft, attackerIdx: room.attackerIdx, defenderIdx: room.defenderIdx });
  room.players.forEach(p => {
    if (p.ws && p.ws.readyState === WebSocket.OPEN) {
      p.ws.send(payload);
    }
  });
}

function handleTimeout(room) {
  stopTimer(room);
  const hasUnbeaten = room.table.some(item => !item.defend);
  if (hasUnbeaten) {
    takeCards(room, room.defenderIdx);
  } else {
    finishTurn(room, false);
  }
}

function initRound(room) {
  stopTimer(room);
  room.deck = createDeck();
  room.trumpCard = room.deck[0];
  room.trumpSuit = room.trumpCard.suit;
  room.table = [];
  room.winner = null;
  room.durak = null;
  room.status = 'playing';

  room.players.forEach(p => p.hand = []);
  dealCards(room);
  
  let minTrumpRank = 15;
  let firstAttacker = 0;
  room.players.forEach((p, idx) => {
    p.hand.forEach(c => {
      if (c.suit === room.trumpSuit && c.rank < minTrumpRank) {
        minTrumpRank = c.rank;
        firstAttacker = idx;
      }
    });
  });
  
  room.attackerIdx = firstAttacker;
  room.defenderIdx = nextIndex(room, room.attackerIdx);
  
  startTimer(room);
  sendState(room);
  processBotTurn(room);
}

function dealCards(room) {
  if (room.players.length === 0) return;
  const drawOrder = [];
  let curr = room.attackerIdx;
  for (let i = 0; i < room.players.length; i++) {
    drawOrder.push(curr);
    curr = nextIndex(room, curr);
  }
  
  const defPos = drawOrder.indexOf(room.defenderIdx);
  if (defPos !== -1) {
    drawOrder.splice(defPos, 1);
    drawOrder.push(room.defenderIdx);
  }

  for (const idx of drawOrder) {
    const p = room.players[idx];
    if (!p) continue;
    while (p.hand.length < 6 && room.deck.length > 0) {
      p.hand.push(room.deck.pop());
    }
  }
}

function checkFinish(room) {
  const active = room.players.filter(p => p.hand.length > 0);
  if (room.deck.length === 0 && active.length <= 1) {
    room.status = 'finished';
    stopTimer(room);
    const pot = room.settings.stake * room.players.length;
    if (active.length === 1) {
      const winningPlayer = room.players.find(p => p.hand.length === 0);
      const losingPlayer = active[0];
      room.durak = losingPlayer ? losingPlayer.name : null;
      room.winner = winningPlayer ? winningPlayer.name : 'Ничья';
      if (winningPlayer) {
        const fee = Math.floor(pot * 0.10);
        const payout = pot - fee;
        winningPlayer.coins += payout;
        economyDb.platformFeeBalance += fee;
        if (winningPlayer.key) setUserBalance(winningPlayer.key, winningPlayer.coins);
        room.players.forEach(pl => { if (!pl.isBot && pl.key) setUserBalance(pl.key, pl.coins); });
      }
    } else {
      room.winner = 'Ничья';
      room.players.forEach(p => {
        p.coins += room.settings.stake;
      });
    }
  }
}

function takeCards(room, pIdx) {
  const p = room.players[pIdx];
  room.table.forEach(item => {
    p.hand.push(item.attack);
    if (item.defend) p.hand.push(item.defend);
  });
  room.table = [];
  dealCards(room);
  checkFinish(room);
  if (room.status === 'playing') {
    room.attackerIdx = nextIndex(room, pIdx);
    room.defenderIdx = nextIndex(room, room.attackerIdx);
    startTimer(room);
  }
  sendState(room);
  processBotTurn(room);
}

function finishTurn(room, took) {
  room.table = [];
  dealCards(room);
  checkFinish(room);
  if (room.status === 'playing') {
    if (took) {
      room.attackerIdx = nextIndex(room, room.defenderIdx);
    } else {
      room.attackerIdx = room.defenderIdx;
    }
    room.defenderIdx = nextIndex(room, room.attackerIdx);
    startTimer(room);
  }
  sendState(room);
  processBotTurn(room);
}

function sendState(room) {
  room.players.forEach((p, idx) => {
    if (!p.ws || p.ws.readyState !== WebSocket.OPEN) return;
    const others = room.players
      .map((other, oIdx) => ({
        index: oIdx,
        name: other.name,
        coins: other.coins,
        cardsCount: other.hand.length,
        isAttacker: oIdx === room.attackerIdx,
        isDefender: oIdx === room.defenderIdx,
        isBot: !!other.isBot
      }))
      .filter((item) => item.index !== idx);

    p.ws.send(JSON.stringify({
      type: 'state',
      roomCode: room.code,
      isPrivate: room.isPrivate,
      myIndex: idx,
      myName: p.name,
      myCoins: p.coins,
      settings: room.settings,
      trumpSuit: room.trumpSuit,
      trumpCard: room.trumpCard,
      deckCount: room.deck.length,
      myHand: p.hand,
      others,
      status: room.status,
      playersCount: room.players.length,
      table: room.table,
      isAttacker: room.attackerIdx === idx,
      isDefender: room.defenderIdx === idx,
      winner: room.winner,
      durak: room.durak,
      pot: room.settings.stake * room.players.length,
      timeLeft: room.timeLeft
    }));
  });
}

function removePlayerFromAllRooms(ws) {
  for (const code in rooms) {
    const r = rooms[code];
    const idx = r.players.findIndex(p => p.ws === ws);
    if (idx !== -1) {
      r.players.splice(idx, 1);
      stopTimer(r);
      r.status = 'waiting';
      r.table = [];
      r.winner = null;
      r.durak = null;
      r.players.forEach(p => p.hand = []);
      sendState(r);
      if (r.isPrivate && r.players.length === 0) {
        delete rooms[code];
      }
    }
  }
}

const server = http.createServer((req, res) => {
  const cleanUrl = (req.url || '/').split('?')[0];
  const reqFile = cleanUrl === '/' ? 'index.html' : path.basename(cleanUrl);
  const filePath = path.join(__dirname, reqFile);
  
  if (req.method === "POST" && cleanUrl === "/api/stars/create-invoice") {
    let rawBody = "";
    req.on("data", chunk => { rawBody += chunk; });
    req.on("end", async () => {
      try {
        const data = JSON.parse(rawBody || "{}");
        const starsAmount = STAR_PACKAGES[Number(data.stars)] ? Number(data.stars) : 50;
        const tgUser = verifyTelegramInitData(data.initData);
        const userKey = tgUser && tgUser.id ? "tg_" + tgUser.id : String(data.userKey || "").trim();
        if (!userKey) {
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: false, error: "Не определён ID игрока" }));
          return;
        }
        const invoiceRes = await tgApiCall("createInvoiceLink", {
          title: "Пополнение баланса (" + starsAmount + " звёзд)",
          description: "Начисление " + starsAmount + " монет для игры в Дурак",
          payload: JSON.stringify({ userKey, stars: starsAmount }),
          provider_token: "",
          currency: "XTR",
          prices: [{ label: starsAmount + " Telegram Stars", amount: starsAmount }]
        });
        if (!invoiceRes.ok || !invoiceRes.result) {
          res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ ok: false, error: invoiceRes.description || "Ошибка создания счёта" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, invoiceLink: invoiceRes.result, balance: getUserBalance(userKey) }));
      } catch (err) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
    return;
  }

  if (req.method === "GET" && cleanUrl === "/api/balance") {
    const urlObj = new URL(req.url, "http://localhost");
    const initData = urlObj.searchParams.get("initData") || "";
    const tgUser = verifyTelegramInitData(initData);
    const userKey = tgUser && tgUser.id ? "tg_" + tgUser.id : String(urlObj.searchParams.get("userKey") || "").trim();
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true, balance: userKey ? getUserBalance(userKey) : 0 }));
    return;
  }

  if (req.method === "POST" && cleanUrl === "/telegram/webhook") {
    let rawBody = "";
    req.on("data", chunk => { rawBody += chunk; });
    req.on("end", async () => {
      try {
        const update = JSON.parse(rawBody || "{}");
        if (update.pre_checkout_query) {
          await tgApiCall("answerPreCheckoutQuery", {
            pre_checkout_query_id: update.pre_checkout_query.id,
            ok: true
          });
        }
        const msg = update.message;
        if (msg && msg.successful_payment) {
          const sp = msg.successful_payment;
          const chargeId = sp.telegram_payment_charge_id;
          if (chargeId && !economyDb.processedCharges[chargeId]) {
            let meta = {};
            try { meta = JSON.parse(sp.invoice_payload || "{}"); } catch (_) {}
            const userKey = meta.userKey || (msg.from && msg.from.id ? "tg_" + msg.from.id : null);
            const credited = Number(meta.stars) || Number(sp.total_amount) || 0;
            if (userKey && credited > 0) {
              const nextBal = getUserBalance(userKey) + credited;
              setUserBalance(userKey, nextBal);
              economyDb.processedCharges[chargeId] = { userKey, credited, at: Date.now() };
              saveEconomy();
            }
          }
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Файл не найден');
      return;
    }
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(content);
  });
});

const wss = new WebSocket.Server({ server });

wss.on('connection', (ws, req) => {
  const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const clientKey = urlObj.searchParams.get('uid') || `anon_${Date.now()}`;
  const clientName = urlObj.searchParams.get('name') || `Игрок`;
  const clientCoins = parseInt(urlObj.searchParams.get('coins') || '1000', 10);

  const player = {
    key: clientKey,
    name: clientName,
    coins: isNaN(clientCoins) ? 1000 : clientCoins,
    ws,
    hand: []
  };

  let currentRoom = findOrCreatePublicRoom(2);
  const botIdx = currentRoom.players.findIndex(p => p.isBot);
  if (botIdx !== -1 && currentRoom.status === 'waiting') {
    currentRoom.players.splice(botIdx, 1);
  }
  currentRoom.players.push(player);
  sendState(currentRoom);

  ws.on('close', () => {
    removePlayerFromAllRooms(ws);
  });

  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch (e) { return; }

    let currentRoom = null;
    for (const code in rooms) {
      if (rooms[code].players.some(p => p.ws === ws)) {
        currentRoom = rooms[code];
        break;
      }
    }
    if (!currentRoom) return;
    const pIdx = currentRoom.players.findIndex(p => p.ws === ws);
    if (pIdx === -1) return;
    const player = currentRoom.players[pIdx];

    if (msg.type === 'sync_coins' && typeof msg.coins === 'number') {
      player.coins = msg.coins;
    }

    if (msg.type === 'create_private_room') {
      if (currentRoom.status === 'playing') return;
      removePlayerFromAllRooms(ws);
      const maxP = parseInt(msg.maxPlayers, 10) || 2;
      const stake = parseInt(msg.stake, 10) || 100;
      const mode = msg.mode || 'podkidnoy';
      const newRoom = createPrivateRoom(maxP, stake, mode);
      newRoom.players.push(player);
      sendState(newRoom);
      return;
    }

    if (msg.type === 'join_room_code') {
      if (currentRoom.status === 'playing') return;
      const targetCode = (msg.code || '').trim().toUpperCase();
      const targetRoom = rooms[targetCode];
      if (!targetRoom) {
        ws.send(JSON.stringify({ type: 'error', message: 'Комната с таким кодом не найдена' }));
        return;
      }
      if (targetRoom.status === 'playing') {
        ws.send(JSON.stringify({ type: 'error', message: 'Игра в этой комнате уже началась' }));
        return;
      }
      if (targetRoom.players.length >= targetRoom.settings.maxPlayers) {
        const botIdx = targetRoom.players.findIndex(p => p.isBot);
        if (targetRoom.status === 'waiting' && botIdx !== -1) {
          targetRoom.players.splice(botIdx, 1);
        } else {
          ws.send(JSON.stringify({ type: 'error', message: 'Комната заполнена' }));
          return;
        }
      } else {
        const botIdx = targetRoom.players.findIndex(p => p.isBot);
        if (targetRoom.status === 'waiting' && botIdx !== -1) {
          targetRoom.players.splice(botIdx, 1);
        }
      }
      removePlayerFromAllRooms(ws);
      targetRoom.players.push(player);
      sendState(targetRoom);
      return;
    }

    if (msg.type === 'change_max_players') {
      if (currentRoom.status === 'waiting') {
        const maxP = parseInt(msg.maxPlayers, 10);
        if ([2, 3, 4].includes(maxP)) {
          if (!currentRoom.isPrivate) {
            removePlayerFromAllRooms(ws);
            const newPub = findOrCreatePublicRoom(maxP);
            newPub.players.push(player);
            sendState(newPub);
          } else {
            currentRoom.settings.maxPlayers = maxP;
            sendState(currentRoom);
          }
        }
      }
    }

    if (msg.type === 'set_settings') {
      if (currentRoom.status === 'waiting') {
        if (msg.mode === 'podkidnoy' || msg.mode === 'perevodnoy') currentRoom.settings.mode = msg.mode;
        if ([50, 100, 250, 500].includes(Number(msg.stake))) currentRoom.settings.stake = Number(msg.stake);
        sendState(currentRoom);
      }
    }

    if (msg.type === 'start_match' || msg.type === 'start_with_bot') {
      if (currentRoom.status !== 'waiting') return;
      
      const playWithBot = msg.type === 'start_with_bot' || currentRoom.players.length < 2;
      
      if (playWithBot) {
        while (currentRoom.players.length < currentRoom.settings.maxPlayers) {
          currentRoom.players.push({
            key: 'bot_' + Math.random().toString(36).slice(2, 6),
            name: getUniqueBotName(currentRoom),
            coins: 1000,
            ws: null,
            hand: [],
            isBot: true
          });
        }
      }

      if (currentRoom.players.length < 2) {
        ws.send(JSON.stringify({ type: 'error', message: 'Нужно минимум 2 игрока для начала!' }));
        return;
      }
      const stake = currentRoom.settings.stake;
      for (const p of currentRoom.players) {
        if (!p.isBot && p.coins < stake) {
          currentRoom.players.forEach(pl => {
            if (pl.ws && pl.ws.readyState === WebSocket.OPEN) {
              pl.ws.send(JSON.stringify({
                type: 'error',
                message: `У игрока ${p.name} недостаточно монет (${p.coins}) для ставки ${stake}!`
              }));
            }
          });
          return;
        }
      }

      currentRoom.players.forEach(p => {
        if (!p.isBot) p.coins -= stake;
      });
      initRound(currentRoom);
      processBotTurn(currentRoom);
    }

    if (msg.type === 'refill_coins') {
      if (player.coins < 50) {
        player.coins = 1000;
        sendState(currentRoom);
      }
    }

    if (msg.type === 'to_lobby') {
      stopTimer(currentRoom);
      currentRoom.status = 'waiting';
      currentRoom.table = [];
      currentRoom.winner = null;
      currentRoom.durak = null;
      currentRoom.players.forEach(p => p.hand = []);
      sendState(currentRoom);
    }

    if (msg.type === 'attack') {
      if (currentRoom.status !== 'playing') return;
      const isAttacker = pIdx === currentRoom.attackerIdx;
      const isDefender = pIdx === currentRoom.defenderIdx;
      
      if (isDefender) return;
      if (currentRoom.table.length === 0 && !isAttacker) return;

      const cardIdx = player.hand.findIndex(c => c.id === msg.cardId);
      if (cardIdx === -1) return;
      const card = player.hand[cardIdx];

      const defender = currentRoom.players[currentRoom.defenderIdx];
      if (currentRoom.table.length >= 6 || currentRoom.table.length >= defender.hand.length) return;

      if (currentRoom.table.length > 0) {
        const ranksOnTable = new Set();
        currentRoom.table.forEach(item => {
          ranksOnTable.add(item.attack.rank);
          if (item.defend) ranksOnTable.add(item.defend.rank);
        });
        if (!ranksOnTable.has(card.rank)) return;
      }

      player.hand.splice(cardIdx, 1);
      currentRoom.table.push({ attack: card, defend: null });
      startTimer(currentRoom);
      sendState(currentRoom);
    processBotTurn(currentRoom);
    }

    if (msg.type === 'defend') {
      if (currentRoom.status !== 'playing' || pIdx !== currentRoom.defenderIdx) return;
      const pairIdx = currentRoom.table.findIndex(item => !item.defend);
      if (pairIdx === -1) return;

      const cardIdx = player.hand.findIndex(c => c.id === msg.cardId);
      if (cardIdx === -1) return;
      const card = player.hand[cardIdx];

      if (canBeat(currentRoom.table[pairIdx].attack, card, currentRoom.trumpSuit)) {
        player.hand.splice(cardIdx, 1);
        currentRoom.table[pairIdx].defend = card;
        startTimer(currentRoom);
        sendState(currentRoom);
    processBotTurn(currentRoom);
      }
    }

    if (msg.type === 'transfer' && currentRoom.settings.mode === 'perevodnoy') {
      if (currentRoom.status !== 'playing' || pIdx !== currentRoom.defenderIdx) return;
      if (currentRoom.table.some(item => item.defend)) return;
      
      const cardIdx = player.hand.findIndex(c => c.id === msg.cardId);
      if (cardIdx === -1) return;
      const card = player.hand[cardIdx];

      if (currentRoom.table.length > 0 && card.rank !== currentRoom.table[0].attack.rank) return;

      const nextDefIdx = nextIndex(currentRoom, currentRoom.defenderIdx);
      const nextDef = currentRoom.players[nextDefIdx];
      if (nextDef.hand.length < currentRoom.table.length + 1) return;

      player.hand.splice(cardIdx, 1);
      currentRoom.table.push({ attack: card, defend: null });
      
      currentRoom.attackerIdx = currentRoom.defenderIdx;
      currentRoom.defenderIdx = nextDefIdx;
      startTimer(currentRoom);
      sendState(currentRoom);
    }

    if (msg.type === 'pass') {
      if (currentRoom.status !== 'playing') return;
      if (currentRoom.table.length === 0) return;
      const allBeaten = currentRoom.table.every(item => item.defend);
      if (!allBeaten) return;
      if (pIdx !== currentRoom.attackerIdx) return;

      finishTurn(currentRoom, false);
    }

    if (msg.type === 'take') {
      if (currentRoom.status !== 'playing' || pIdx !== currentRoom.defenderIdx) return;
      if (currentRoom.table.length === 0) return;
      takeCards(currentRoom, pIdx);
    }

    if (msg.type === 'restart') {
      const stake = currentRoom.settings.stake;
      for (const p of currentRoom.players) {
        if (p.coins < stake) {
          ws.send(JSON.stringify({ type: 'error', message: `Недостаточно монет (${p.coins}) для ставки ${stake}!` }));
          return;
        }
      }
      currentRoom.players.forEach(p => {
        p.coins -= stake;
      });
      initRound(currentRoom);
    }

    if (msg.type === 'reaction') {
      const payload = JSON.stringify({ type: 'reaction', fromName: player.name, emoji: msg.emoji });
      currentRoom.players.forEach(p => {
        if (p.ws && p.ws.readyState === WebSocket.OPEN) p.ws.send(payload);
      });
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Сервер Дурак запущен на порту ${PORT}`);
});
