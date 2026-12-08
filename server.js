const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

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
  if (room.status !== 'playing') return;
  if (room.botTimeout) return;

  const attacker = room.players[room.attackerIdx];
  const defender = room.players[room.defenderIdx];

  let isBotTurn = false;
  if (attacker && attacker.isBot && room.table.length === 0) isBotTurn = true;
  if (defender && defender.isBot && room.table.some(item => !item.defend)) isBotTurn = true;
  if (attacker && attacker.isBot && room.table.length > 0 && room.table.every(item => item.defend)) isBotTurn = true;

  if (!isBotTurn) return;

  room.botTimeout = setTimeout(() => {
    room.botTimeout = null;
    room.botTimeout = null;
    if (room.status !== 'playing') return;

    const curAttacker = room.players[room.attackerIdx];
    const curDefender = room.players[room.defenderIdx];

    if (curAttacker && curAttacker.isBot && room.table.length === 0) {
      const card = chooseBotAttackCard(curAttacker, room.trumpSuit);
      if (card) {
        const idx = curAttacker.hand.findIndex(c => c.id === card.id);
        if (idx !== -1) {
          curAttacker.hand.splice(idx, 1);
          room.table.push({ attack: card, defend: null });
          startTimer(room);
          sendState(room);
          processBotTurn(room);
        }
      }
      return;
    }

    if (curAttacker && curAttacker.isBot && room.table.length > 0 && room.table.every(item => item.defend)) {
      const canThrowIn = room.table.length < 6 && curDefender.hand.length > room.table.length;
      const matchingCard = canThrowIn ? chooseBotThrowInCard(curAttacker, room.table, room.trumpSuit) : null;

      if (matchingCard && Math.random() < 0.7) {
        const idx = curAttacker.hand.findIndex(c => c.id === matchingCard.id);
        if (idx !== -1) {
          curAttacker.hand.splice(idx, 1);
          room.table.push({ attack: matchingCard, defend: null });
          startTimer(room);
          sendState(room);
          processBotTurn(room);
          return;
        }
      }

      finishTurn(room, false);
      return;
    }

    if (curDefender && curDefender.isBot && room.table.some(item => !item.defend)) {
      if (room.settings.mode === 'perevodnoy' && !room.table.some(item => item.defend) && room.table.length > 0) {
        const transCard = chooseBotTransferCard(curDefender, room);
        if (transCard && Math.random() < 0.6) {
          const nextDefIdx = nextIndex(room, room.defenderIdx);
          const nextDef = room.players[nextDefIdx];
          if (nextDef.hand.length >= room.table.length + 1) {
            const idx = curDefender.hand.findIndex(c => c.id === transCard.id);
            if (idx !== -1) {
              curDefender.hand.splice(idx, 1);
              room.table.push({ attack: transCard, defend: null });
              room.attackerIdx = room.defenderIdx;
              room.defenderIdx = nextDefIdx;
              startTimer(room);
              sendState(room);
              processBotTurn(room);
              return;
            }
          }
        }
      }

      const unbeatenItem = room.table.find(item => !item.defend);
      if (unbeatenItem) {
        const defCard = chooseBotDefenseCard(curDefender, unbeatenItem.attack, room.trumpSuit);
        if (defCard) {
          const idx = curDefender.hand.findIndex(c => c.id === defCard.id);
          if (idx !== -1) {
            curDefender.hand.splice(idx, 1);
            unbeatenItem.defend = defCard;
            startTimer(room);
            sendState(room);
            processBotTurn(room);
            return;
          }
        } else {
          takeCards(room, room.defenderIdx);
          return;
        }
      }
    }

  }, 800);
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
        winningPlayer.coins += pot;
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
