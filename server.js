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

let roomSettings = {
  mode: 'podkidnoy', // 'podkidnoy' or 'perevodnoy'
  deckSize: 36,
  maxPlayers: 2,
  stake: 100
};

let players = [];
let deck = [];
let trumpCard = null;
let trumpSuit = null;
let table = [];
let status = 'waiting'; // 'waiting', 'playing', 'finished'
let attackerIdx = 0;
let defenderIdx = 1;
let winner = null;
let durak = null;
let turnTimer = null;
let timeLeft = 30;

function nextIndex(idx) {
  if (players.length === 0) return 0;
  return (idx + 1) % players.length;
}

function getActivePlayers() {
  return players.filter(p => p.hand.length > 0 || deck.length > 0);
}

function dealCards() {
  if (players.length === 0) return;
  const drawOrder = [];
  let curr = attackerIdx;
  for (let i = 0; i < players.length; i++) {
    drawOrder.push(curr);
    curr = nextIndex(curr);
  }
  
  const defPos = drawOrder.indexOf(defenderIdx);
  if (defPos !== -1) {
    drawOrder.splice(defPos, 1);
    drawOrder.push(defenderIdx);
  }

  for (const idx of drawOrder) {
    const p = players[idx];
    if (!p) continue;
    while (p.hand.length < 6 && deck.length > 0) {
      p.hand.push(deck.pop());
    }
  }
}

function startTimer() {
  stopTimer();
  timeLeft = 30;
  turnTimer = setInterval(() => {
    timeLeft--;
    if (timeLeft <= 0) {
      handleTimeout();
    }
    broadcastTimer();
  }, 1000);
}

function stopTimer() {
  if (turnTimer) {
    clearInterval(turnTimer);
    turnTimer = null;
  }
}

function broadcastTimer() {
  const payload = JSON.stringify({ type: 'timer', timeLeft, attackerIdx, defenderIdx });
  players.forEach(p => {
    if (p.ws && p.ws.readyState === WebSocket.OPEN) {
      p.ws.send(payload);
    }
  });
}

function handleTimeout() {
  stopTimer();
  const hasUnbeaten = table.some(item => !item.defend);
  if (hasUnbeaten) {
    takeCards(defenderIdx);
  } else {
    finishTurn(false);
  }
}

function initRound() {
  stopTimer();
  deck = createDeck();
  trumpCard = deck[0];
  trumpSuit = trumpCard.suit;
  table = [];
  winner = null;
  durak = null;
  status = 'playing';

  players.forEach(p => p.hand = []);
  dealCards();
  
  let minTrumpRank = 15;
  let firstAttacker = 0;
  players.forEach((p, idx) => {
    p.hand.forEach(c => {
      if (c.suit === trumpSuit && c.rank < minTrumpRank) {
        minTrumpRank = c.rank;
        firstAttacker = idx;
      }
    });
  });
  
  attackerIdx = firstAttacker;
  defenderIdx = nextIndex(attackerIdx);
  
  startTimer();
  sendState();
}

function checkFinish() {
  const active = players.filter(p => p.hand.length > 0);
  if (deck.length === 0 && active.length <= 1) {
    status = 'finished';
    stopTimer();
    const pot = roomSettings.stake * 2;
    if (active.length === 1) {
      const winningPlayer = players.find(p => p.hand.length === 0);
      const losingPlayer = active[0];
      durak = losingPlayer ? losingPlayer.name : null;
      winner = winningPlayer ? winningPlayer.name : 'Ничья';
      if (winningPlayer) {
        winningPlayer.coins += pot;
      }
    } else {
      winner = 'Ничья';
      // Return stakes on draw
      players.forEach(p => {
        p.coins += roomSettings.stake;
      });
    }
  }
}

function takeCards(pIdx) {
  const p = players[pIdx];
  table.forEach(item => {
    p.hand.push(item.attack);
    if (item.defend) p.hand.push(item.defend);
  });
  table = [];
  dealCards();
  checkFinish();
  if (status === 'playing') {
    attackerIdx = nextIndex(pIdx);
    defenderIdx = nextIndex(attackerIdx);
    startTimer();
  }
  sendState();
}

function finishTurn(took) {
  table = [];
  dealCards();
  checkFinish();
  if (status === 'playing') {
    if (took) {
      attackerIdx = nextIndex(defenderIdx);
    } else {
      attackerIdx = defenderIdx;
    }
    defenderIdx = nextIndex(attackerIdx);
    startTimer();
  }
  sendState();
}

function sendState() {
  players.forEach((p, idx) => {
    if (!p.ws || p.ws.readyState !== WebSocket.OPEN) return;
    const others = players
      .map((other, oIdx) => ({
        index: oIdx,
        name: other.name,
        coins: other.coins,
        cardsCount: other.hand.length,
        isAttacker: oIdx === attackerIdx,
        isDefender: oIdx === defenderIdx
      }))
      .filter((item) => item.index !== idx);

    p.ws.send(JSON.stringify({
      type: 'state',
      myIndex: idx,
      myName: p.name,
      myCoins: p.coins,
      settings: roomSettings,
      trumpSuit,
      trumpCard,
      deckCount: deck.length,
      myHand: p.hand,
      others,
      status,
      playersCount: players.length,
      table,
      isAttacker: attackerIdx === idx,
      isDefender: defenderIdx === idx,
      winner,
      durak,
      pot: roomSettings.stake * 2,
      timeLeft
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
  const clientKey = urlObj.searchParams.get('uid') || `anon_${Date.now()}`;
  const clientName = urlObj.searchParams.get('name') || `Игрок ${players.length + 1}`;
  const clientCoins = parseInt(urlObj.searchParams.get('coins') || '1000', 10);

  if (players.length >= roomSettings.maxPlayers) {
    ws.send(JSON.stringify({ type: 'error', message: 'Стол заполнен' }));
    ws.close();
    return;
  }

  const player = {
    key: clientKey,
    name: clientName,
    coins: isNaN(clientCoins) ? 1000 : clientCoins,
    ws,
    hand: []
  };
  players.push(player);

  sendState();

  ws.on('close', () => {
    const idx = players.findIndex(p => p.ws === ws);
    if (idx !== -1) {
      players.splice(idx, 1);
      stopTimer();
      status = 'waiting';
      table = [];
      winner = null;
      durak = null;
      sendState();
    }
  });

  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch (e) { return; }

    const pIdx = players.findIndex(p => p.ws === ws);
    if (pIdx === -1) return;
    const player = players[pIdx];

    if (msg.type === 'sync_coins' && typeof msg.coins === 'number') {
      player.coins = msg.coins;
    }

    if (msg.type === 'set_settings') {
      if (status === 'waiting') {
        if (msg.mode === 'podkidnoy' || msg.mode === 'perevodnoy') roomSettings.mode = msg.mode;
        if ([50, 100, 250, 500].includes(Number(msg.stake))) roomSettings.stake = Number(msg.stake);
        sendState();
      }
    }

    if (msg.type === 'start_match') {
      if (status !== 'waiting') return;
      if (players.length < 2) {
        ws.send(JSON.stringify({ type: 'error', message: 'Ожидание второго игрока...' }));
        return;
      }
      const stake = roomSettings.stake;
      for (const p of players) {
        if (p.coins < stake) {
          players.forEach(pl => {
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

      // Deduct stake from players and start round
      players.forEach(p => {
        p.coins -= stake;
      });
      initRound();
    }

    if (msg.type === 'refill_coins') {
      if (player.coins < 50) {
        player.coins = 1000;
        sendState();
      }
    }

    if (msg.type === 'to_lobby') {
      stopTimer();
      status = 'waiting';
      table = [];
      winner = null;
      durak = null;
      players.forEach(p => p.hand = []);
      sendState();
    }

    if (msg.type === 'attack') {
      if (status !== 'playing') return;
      const isAttacker = pIdx === attackerIdx;
      const isDefender = pIdx === defenderIdx;
      
      if (isDefender) return;
      if (table.length === 0 && !isAttacker) return;

      const cardIdx = player.hand.findIndex(c => c.id === msg.cardId);
      if (cardIdx === -1) return;
      const card = player.hand[cardIdx];

      const defender = players[defenderIdx];
      if (table.length >= 6 || table.length >= defender.hand.length) return;

      if (table.length > 0) {
        const ranksOnTable = new Set();
        table.forEach(item => {
          ranksOnTable.add(item.attack.rank);
          if (item.defend) ranksOnTable.add(item.defend.rank);
        });
        if (!ranksOnTable.has(card.rank)) return;
      }

      player.hand.splice(cardIdx, 1);
      table.push({ attack: card, defend: null });
      startTimer();
      sendState();
    }

    if (msg.type === 'defend') {
      if (status !== 'playing' || pIdx !== defenderIdx) return;
      const pairIdx = table.findIndex(item => !item.defend);
      if (pairIdx === -1) return;

      const cardIdx = player.hand.findIndex(c => c.id === msg.cardId);
      if (cardIdx === -1) return;
      const card = player.hand[cardIdx];

      if (canBeat(table[pairIdx].attack, card, trumpSuit)) {
        player.hand.splice(cardIdx, 1);
        table[pairIdx].defend = card;
        startTimer();
        sendState();
      }
    }

    if (msg.type === 'transfer' && roomSettings.mode === 'perevodnoy') {
      if (status !== 'playing' || pIdx !== defenderIdx) return;
      if (table.some(item => item.defend)) return;
      
      const cardIdx = player.hand.findIndex(c => c.id === msg.cardId);
      if (cardIdx === -1) return;
      const card = player.hand[cardIdx];

      if (table.length > 0 && card.rank !== table[0].attack.rank) return;

      const nextDefIdx = nextIndex(defenderIdx);
      const nextDef = players[nextDefIdx];
      if (nextDef.hand.length < table.length + 1) return;

      player.hand.splice(cardIdx, 1);
      table.push({ attack: card, defend: null });
      
      attackerIdx = defenderIdx;
      defenderIdx = nextDefIdx;
      startTimer();
      sendState();
    }

    if (msg.type === 'pass') {
      if (status !== 'playing') return;
      if (table.length === 0) return;
      const allBeaten = table.every(item => item.defend);
      if (!allBeaten) return;
      if (pIdx !== attackerIdx) return;

      finishTurn(false);
    }

    if (msg.type === 'take') {
      if (status !== 'playing' || pIdx !== defenderIdx) return;
      if (table.length === 0) return;
      takeCards(pIdx);
    }

    if (msg.type === 'restart') {
      // Restart game with current settings if both players have enough coins for stake
      const stake = roomSettings.stake;
      for (const p of players) {
        if (p.coins < stake) {
          ws.send(JSON.stringify({ type: 'error', message: `Недостаточно монет (${p.coins}) для ставки ${stake}!` }));
          return;
        }
      }
      players.forEach(p => {
        p.coins -= stake;
      });
      initRound();
    }

    if (msg.type === 'reaction') {
      const payload = JSON.stringify({ type: 'reaction', fromName: player.name, emoji: msg.emoji });
      players.forEach(p => {
        if (p.ws && p.ws.readyState === WebSocket.OPEN) p.ws.send(payload);
      });
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Сервер Дурак запущен на порту ${PORT}`);
});
