let currentPot = 0;
const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const SUITS = ['hearts', 'diamonds', 'clubs', 'spades'];
const ALL_RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8'
};

function getRanks(deckSize) {
  if (deckSize === 24) return [9, 10, 11, 12, 13, 14];
  if (deckSize === 52) return ALL_RANKS;
  return [6, 7, 8, 9, 10, 11, 12, 13, 14];
}

function createDeck(deckSize = 36) {
  const ranks = getRanks(deckSize);
  const deck = [];
  for (const suit of SUITS) {
    for (const rank of ranks) {
      deck.push({ suit, rank, id: `${rank}_${suit}` });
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

const roomSettings = {
  mode: 'throw',
  modes: ['подкидной'],
  deckSize: 36,
  maxPlayers: 2,
  stake: 100,
  speed: 1,
  isPrivate: false
};

let deck = [];
let trumpCard = null;
let trumpSuit = null;
let players = [];
let table = [];
let attackerIdx = 0;
let defenderIdx = 1;
let status = 'waiting';
let winner = null;

function nextActiveIndex(fromIdx, step = 1) {
  if (players.length === 0) return 0;
  return (fromIdx + step + players.length) % players.length;
}

function dealCards() {
  if (players.length === 0) return;
  const order = [];
  for (let i = 0; i < players.length; i++) {
    order.push((attackerIdx + i) % players.length);
  }
  for (const idx of order) {
    const p = players[idx];
    if (!p) continue;
    while (p.hand.length < 6 && deck.length > 0) {
      p.hand.push(deck.pop());
    }
  }
}

function checkFinish() {
  if (deck.length > 0 || players.length < 2) return;
  const activePlayers = players.filter((p) => p.hand.length > 0);
  if (activePlayers.length <= 1) {
    status = 'finished';
  if (!settledRound && currentPot > 0) {
    settledRound = true;
    const winPlayer = players.find((pl) => pl.hand.length === 0) || players.find((pl) => !pl.isBot);
    if (winPlayer) winPlayer.coins = (winPlayer.coins ?? 0) + currentPot;
    currentPot = 0;
  }
    winner = activePlayers.length === 1 ? activePlayers[0].name : 'Ничья';
  }
}

function initRound() {
  deck = createDeck(roomSettings.deckSize);
  trumpCard = deck[0] || null;
  trumpSuit = trumpCard ? trumpCard.suit : 'hearts';
  table = [];
  winner = null;

  for (const p of players) {
    p.hand = [];
  }

  attackerIdx = 0;
  defenderIdx = players.length > 1 ? 1 : 0;

  if (players.length >= 2) {
    status = 'playing';
    dealCards();
  } else {
    status = 'waiting';
  }
}


function findBestDefendCard(attackCard) {
  const bot = players[defenderIdx];
  if (!bot) return null;
  const valid = bot.hand
    .filter((c) => canBeat(attackCard, c, trumpSuit))
    .sort((a, b) => {
      const aTrump = a.suit === trumpSuit ? 1 : 0;
      const bTrump = b.suit === trumpSuit ? 1 : 0;
      if (aTrump !== bTrump) return aTrump - bTrump;
      return a.rank - b.rank;
    });
  return valid[0] || null;
}

function findBestAttackCard(isOpening) {
  const bot = players[attackerIdx];
  const defender = players[defenderIdx];
  if (!bot || !defender || table.length >= defender.hand.length) return null;

  let candidates = bot.hand.slice();
  if (!isOpening) {
    const allowedRanks = new Set();
    for (const pair of table) {
      allowedRanks.add(pair.attack.rank);
      if (pair.defend) allowedRanks.add(pair.defend.rank);
    }
    candidates = candidates.filter((c) => allowedRanks.has(c.rank));
  }

  candidates.sort((a, b) => {
    const aTrump = a.suit === trumpSuit ? 1 : 0;
    const bTrump = b.suit === trumpSuit ? 1 : 0;
    if (aTrump !== bTrump) return aTrump - bTrump;
    return a.rank - b.rank;
  });

  if (candidates.length === 0) return null;
  const chosen = candidates[0];
  // Не тратим козырь выше 10 при первом подкидывании, если есть другие варианты
  if (!isOpening && chosen.suit === trumpSuit && chosen.rank > 10 && candidates.length > 1) {
    const nonTrump = candidates.find((c) => c.suit !== trumpSuit);
    if (nonTrump) return nonTrump;
  }
  return chosen;
}

function runBotTurnIfNeeded() {
  if (status !== 'playing' || players.length < 2) return;

  const attacker = players[attackerIdx];
  const defender = players[defenderIdx];
  if (!attacker || !defender) return;

  // Если защищается бот
  if (defender.isBot) {
    const undefendedPair = table.find((item) => !item.defend);
    if (undefendedPair) {
      const defCard = findBestDefendCard(undefendedPair.attack);
      if (defCard) {
        const pos = defender.hand.findIndex((c) => c.id === defCard.id);
        defender.hand.splice(pos, 1);
        undefendedPair.defend = defCard;
        sendState();
        setTimeout(runBotTurnIfNeeded, 950);
        return;
      } else {
        // Бот берёт карты со стола
        for (const item of table) {
          defender.hand.push(item.attack);
          if (item.defend) defender.hand.push(item.defend);
        }
        table = [];
        dealCards();
        checkFinish();
        if (status === 'playing') {
          attackerIdx = nextActiveIndex(defenderIdx, 1);
          defenderIdx = nextActiveIndex(attackerIdx, 1);
        }
        sendState();
        setTimeout(runBotTurnIfNeeded, 950);
        return;
      }
    }
  }

  // Если атакует бот
  if (attacker.isBot) {
    const isOpening = table.length === 0;
    const allDefended = table.length > 0 && table.every((item) => item.defend);

    if (isOpening || allDefended) {
      if (!isOpening && table.length >= 4) {
        table = [];
        dealCards();
        checkFinish();
        if (status === 'playing') {
          attackerIdx = nextActiveIndex(defenderIdx, 0);
          defenderIdx = nextActiveIndex(attackerIdx, 1);
        }
        sendState();
        setTimeout(runBotTurnIfNeeded, 950);
        return;
      }

      const atkCard = findBestAttackCard(isOpening);
      if (atkCard) {
        const pos = attacker.hand.findIndex((c) => c.id === atkCard.id);
        attacker.hand.splice(pos, 1);
        table.push({ attack: atkCard, defend: null });
        sendState();
        setTimeout(runBotTurnIfNeeded, 950);
        return;
      } else if (!isOpening && allDefended) {
        table = [];
        dealCards();
        checkFinish();
        if (status === 'playing') {
          attackerIdx = nextActiveIndex(defenderIdx, 0);
          defenderIdx = nextActiveIndex(attackerIdx, 1);
        }
        sendState();
        setTimeout(runBotTurnIfNeeded, 950);
        return;
      }
    }
  }
}

function sendState() {
  players.forEach((p, idx) => {
    if (!p.ws || p.ws.readyState !== WebSocket.OPEN) return;
    const others = players
      .map((other, oIdx) => ({
        index: oIdx,
        name: other.name,
        cardsCount: other.hand.length,
        isAttacker: oIdx === attackerIdx,
        isDefender: oIdx === defenderIdx
      }))
      .filter((item) => item.index !== idx);

    p.ws.send(JSON.stringify({
      type: 'state',
      myIndex: idx,
      myName: p.name,
      settings: roomSettings,
      pot: currentPot,
      trumpSuit,
      trumpCard,
      deckCount: deck.length,
      myHand: p.hand,
      others,
      playersCount: players.length,
      table,
      isAttacker: attackerIdx === idx,
      isDefender: defenderIdx === idx,
      status,
      winner
    }));
  });
}

const server = http.createServer((req, res) => {
  const cleanUrl = (req.url || '/').split('?')[0];
  const reqFile = cleanUrl === '/' ? 'index.html' : path.basename(cleanUrl);
  const filePath = path.join(__dirname, reqFile);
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
  const clientKey = urlObj.searchParams.get('uid') || `anon_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const clientName = urlObj.searchParams.get('name') || '';

  const existingIdx = players.findIndex((p) => p.key === clientKey);
  if (existingIdx !== -1) {
    try {
      if (players[existingIdx].ws && players[existingIdx].ws.readyState === WebSocket.OPEN) {
        players[existingIdx].ws.close();
      }
    } catch {}
    players[existingIdx].ws = ws;
    if (clientName) players[existingIdx].name = clientName;
    if (!trumpCard) initRound();
    sendState();
  } else {
    if (players.length >= roomSettings.maxPlayers) {
      ws.send(JSON.stringify({ type: 'error', message: `Стол заполнен (${roomSettings.maxPlayers} игроков)` }));
      ws.close();
      return;
    }

    const idx = players.length;
    players.push({
      key: clientKey,
      name: clientName || `Игрок ${idx + 1}`,
      ws,
      hand: []
    });

    if (players.length >= 2) {
      initRound();
    } else {
      status = 'waiting';
      if (!trumpCard) {
        deck = createDeck(roomSettings.deckSize);
        trumpCard = deck[0] || null;
        trumpSuit = trumpCard ? trumpCard.suit : 'hearts';
      }
    }
    sendState();
  }

  ws.on('close', () => {
    const idx = players.findIndex((p) => p.ws === ws);
    if (idx !== -1) {
      players.splice(idx, 1);
      table = [];
      winner = null;
      if (players.length < 2) {
        status = 'waiting';
        attackerIdx = 0;
        defenderIdx = 0;
      } else {
        initRound();
      }
      sendState();
    }
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
  } catch {
  }
    if (msg && msg.type === 'bind_referral') {
      const res = bindReferral(msg.userId, msg.referrerId, (targetId, amount) => {
        if (typeof players !== "undefined" && Array.isArray(players)) {
          for (const pl of players) {
            if (String(pl.key || pl.id || pl.userId || "") === String(targetId)) {
              pl.coins = (pl.coins ?? 100) + amount;
            }
          }
        }
      });
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'referral_bound', ...res }));
      if (typeof sendState === "function") sendState();
      return;
    }

    if (msg.type === 'play_vs_bot') {
  players = players.filter((p) => !p.isBot);
  let human = players.find((p) => p.ws === ws);
  if (!human) {
    const idx = players.length;
    human = {
      key: 'ws_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      name: 'Игрок ' + (idx + 1),
      ws,
      hand: [],
      coins: 500
    };
    players.push(human);
  }
  if (typeof human.coins !== 'number') human.coins = 500;

  const neededBots = Math.max(1, Math.min(roomSettings.maxPlayers || 2, 2) - players.length);
  for (let i = 0; i < neededBots; i++) {
    players.push({
      key: `bot_${Date.now()}_${i}`,
      name: i === 0 ? 'Бот Василий' : `Бот ${i + 1}`,
      ws: null,
      isBot: true,
      coins: 500,
      hand: []
    });
  }

  const stake = Number(roomSettings.stake) || 25;
  if (human.coins < stake) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'error', message: `Не хватает монет на ставку ${stake}` }));
    }
    sendState();
    return;
  }

  human.coins = human.coins - stake;
  currentPot = stake * (players.length || 2);
  settledRound = false;
  initRound();
  sendState();
  setTimeout(runBotTurnIfNeeded, 850);
  return;
}

if (msg.type === 'start_match') {
      const stake = roomSettings.stake || 25;
      const activeHumans = players.filter((p) => !p.isBot);
      if (activeHumans.length < 2) {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'error', message: `Ожидание второго игрока на ставку ${stake} 🪙` }));
        }
        sendState();
        return;
      }
      for (const pl of activeHumans) {
        if ((pl.coins ?? 100) < stake) {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'error', message: `У одного из игроков не хватает монет на ставку ${stake} 🪙` }));
          }
          return;
        }
      }
      for (const pl of activeHumans) {
        pl.coins = (pl.coins ?? 100) - stake;
      }
      currentPot = stake * activeHumans.length;
      settledRound = false;
      initRound();
      sendState();
      return;
    }

    if (msg.type === 'set_settings') {
  if (msg.mode === 'throw' || msg.mode === 'pass') roomSettings.mode = msg.mode;
  if (Array.isArray(msg.modes) && msg.modes.length > 0) roomSettings.modes = msg.modes;
  if ([24, 36, 52].includes(Number(msg.deckSize))) roomSettings.deckSize = Number(msg.deckSize);
  const mp = Number(msg.maxPlayers);
  if (mp >= 2 && mp <= 6 && mp >= players.length) roomSettings.maxPlayers = mp;
  const st = Number(msg.stake);
  if (Number.isFinite(st) && st >= 100 && st <= 10000000) roomSettings.stake = st;
  if (msg.speed === 1 || msg.speed === 2) roomSettings.speed = msg.speed;
  if (typeof msg.isPrivate === 'boolean') roomSettings.isPrivate = msg.isPrivate;
  initRound();
  sendState();
  return;
}

    if (msg.type === 'restart') {
      initRound();
      sendState();
      setTimeout(runBotTurnIfNeeded, 450);
      return;
    }

    if (msg.type === 'reaction') {
      const sender = players.find((p) => p.ws === ws);
      const allowed = ['😂', '🔥', '😎', '😡', '👏', '🃏'];
      const emoji = allowed.includes(msg.emoji) ? msg.emoji : '😎';
      const now = Date.now();
      if (sender) {
        if (sender.lastReactionAt && now - sender.lastReactionAt < 700) return;
        sender.lastReactionAt = now;
      }
      const payload = JSON.stringify({
        type: 'reaction',
        fromName: sender ? sender.name : 'Игрок',
        emoji
      });
      players.forEach((p) => {
        if (p.ws && p.ws.readyState === WebSocket.OPEN) {
          p.ws.send(payload);
        }
      });
      return;
    }

    const playerIdx = players.findIndex((p) => p.ws === ws);
    if (playerIdx === -1 || status !== 'playing') return;

    if (msg.type === 'attack' && playerIdx === attackerIdx) {
      const defender = players[defenderIdx];
      if (!defender || table.length >= defender.hand.length) return;

      const p = players[playerIdx];
      const pos = p.hand.findIndex((c) => c.id === msg.cardId);
      if (pos === -1) return;
      const card = p.hand[pos];

      if (table.length > 0) {
        const allowedRanks = new Set();
        for (const pair of table) {
          allowedRanks.add(pair.attack.rank);
          if (pair.defend) allowedRanks.add(pair.defend.rank);
        }
        if (!allowedRanks.has(card.rank)) return;
      }

      p.hand.splice(pos, 1);
      table.push({ attack: card, defend: null });
      sendState();
      setTimeout(runBotTurnIfNeeded, 950);
    }

    if (msg.type === 'transfer' && playerIdx === defenderIdx && roomSettings.mode === 'pass') {
      const hasDefended = table.some((item) => item.defend);
      if (hasDefended || table.length === 0) return;

      const nextDefIdx = nextActiveIndex(defenderIdx, 1);
      const nextDef = players[nextDefIdx];
      if (!nextDef || nextDef.hand.length < table.length + 1) return;

      const p = players[playerIdx];
      const pos = p.hand.findIndex((c) => c.id === msg.cardId);
      if (pos === -1) return;
      const card = p.hand[pos];

      const sameRankEverywhere = table.every((item) => item.attack.rank === card.rank);
      if (!sameRankEverywhere) return;

      p.hand.splice(pos, 1);
      table.push({ attack: card, defend: null });
      attackerIdx = defenderIdx;
      defenderIdx = nextDefIdx;
      sendState();
    }

    if (msg.type === 'defend' && playerIdx === defenderIdx) {
      const pair = table.find((item) => !item.defend);
      if (!pair) return;

      const p = players[playerIdx];
      const pos = p.hand.findIndex((c) => c.id === msg.cardId);
      if (pos === -1) return;
      const card = p.hand[pos];

      if (!canBeat(pair.attack, card, trumpSuit)) return;

      p.hand.splice(pos, 1);
      pair.defend = card;
      sendState();
      setTimeout(runBotTurnIfNeeded, 950);
    }

    if (msg.type === 'pass' && playerIdx === attackerIdx) {
      if (table.length === 0 || !table.every((item) => item.defend)) return;
      table = [];
      dealCards();
      checkFinish();
      if (status === 'playing') {
        attackerIdx = nextActiveIndex(defenderIdx, 0);
        defenderIdx = nextActiveIndex(attackerIdx, 1);
      }
      sendState();
      setTimeout(runBotTurnIfNeeded, 950);
    }

    if (msg.type === 'take' && playerIdx === defenderIdx) {
      if (table.length === 0) return;
      const p = players[playerIdx];
      for (const item of table) {
        p.hand.push(item.attack);
        if (item.defend) p.hand.push(item.defend);
      }
      table = [];
      dealCards();
      checkFinish();
      if (status === 'playing') {
        attackerIdx = nextActiveIndex(defenderIdx, 1);
        defenderIdx = nextActiveIndex(attackerIdx, 1);
      }
      sendState();
      setTimeout(runBotTurnIfNeeded, 950);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Сервер Дурак запущен на порту ${PORT}`);
});

// REFERRAL_SYSTEM_V1
const FIRST_DEPOSIT_REF_RATE = 0.10;
const REF_JOIN_INVITER_COINS = 100;
const REF_JOIN_INVITED_COINS = 50;
const referralStore = new Map();
const userSockets = new Map();

function registerUserSocket(userId, ws) {
  const id = String(userId || "").trim();
  if (!id || !ws) return;
  if (!userSockets.has(id)) userSockets.set(id, new Set());
  userSockets.get(id).add(ws);
  ws.on("close", () => {
    const set = userSockets.get(id);
    if (set) {
      set.delete(ws);
      if (set.size === 0) userSockets.delete(id);
    }
  });
}

function sendToUser(userId, payload) {
  const id = String(userId || "").trim();
  const set = userSockets.get(id);
  if (!set) return;
  const raw = JSON.stringify(payload);
  for (const sock of set) {
    if (sock && sock.readyState === WebSocket.OPEN) {
      sock.send(raw);
    }
  }
}

function getOrCreateRefProfile(userId) {
  const id = String(userId || "").trim();
  if (!id) return null;
  if (!referralStore.has(id)) {
    referralStore.set(id, {
      userId: id,
      referredBy: null,
      referrals: [],
      joinBonusAwarded: false,
      earnedFromReferrals: 0,
      firstDepositDone: false,
      earnedCoinsFromFirstDeposits: 0
    });
  }
  return referralStore.get(id);
}

function getRefStats(userId) {
  const prof = getOrCreateRefProfile(userId);
  if (!prof) return { referralsCount: 0, earnedCoins: 0, referredBy: null };
  return {
    referralsCount: Array.isArray(prof.referrals) ? prof.referrals.length : 0,
    earnedCoins: Number(prof.earnedFromReferrals || 0),
    referredBy: prof.referredBy || null
  };
}

function bindReferral(userId, referrerId, creditCoinsFn) {
  const uid = String(userId || "").trim();
  const rid = String(referrerId || "").trim();
  if (!uid || !rid || uid === rid) return { ok: false, reason: "invalid" };
  const user = getOrCreateRefProfile(uid);
  const ref = getOrCreateRefProfile(rid);
  if (user.referredBy) {
    return { ok: false, reason: "already_bound", referredBy: user.referredBy, stats: getRefStats(uid) };
  }
  user.referredBy = rid;
  if (!ref.referrals.includes(uid)) ref.referrals.push(uid);
  let inviterBonus = 0;
  let invitedBonus = 0;
  if (!user.joinBonusAwarded) {
    user.joinBonusAwarded = true;
    inviterBonus = REF_JOIN_INVITER_COINS;
    invitedBonus = REF_JOIN_INVITED_COINS;
    ref.earnedFromReferrals = (ref.earnedFromReferrals || 0) + inviterBonus;
    if (typeof creditCoinsFn === "function") {
      creditCoinsFn(rid, inviterBonus);
      creditCoinsFn(uid, invitedBonus);
    }
  }
  return {
    ok: true,
    referredBy: rid,
    inviterBonus,
    invitedBonus,
    inviterStats: getRefStats(rid),
    invitedStats: getRefStats(uid)
  };
}
function recordFirstDepositCoins(userId, coinsAmount, creditCoinsFn) {
  const uid = String(userId || "").trim();
  const num = Number(coinsAmount) || 0;
  const user = getOrCreateRefProfile(uid);
  if (!user || num <= 0 || user.firstDepositDone) return { bonusCoins: 0, referrerId: null };
  user.firstDepositDone = true;
  if (!user.referredBy) return { bonusCoins: 0, referrerId: null };
  const bonusCoins = Math.floor(num * FIRST_DEPOSIT_REF_RATE);
  const ref = getOrCreateRefProfile(user.referredBy);
  if (ref && bonusCoins > 0) {
    ref.earnedCoinsFromFirstDeposits += bonusCoins;
    if (typeof creditCoinsFn === "function") creditCoinsFn(user.referredBy, bonusCoins);
  }
  return { bonusCoins, referrerId: user.referredBy };
}
