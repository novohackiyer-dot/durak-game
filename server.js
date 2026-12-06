const http = require('http');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const SUITS = ['hearts', 'diamonds', 'clubs', 'spades'];
const RANKS = [6, 7, 8, 9, 10, 11, 12, 13, 14];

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

let deck = [];
let trumpCard = null;
let trumpSuit = null;
let players = [];
let table = [];
let attackerIdx = 0;
let defenderIdx = 1;
let status = 'waiting';
let winner = null;

function initRound() {
  deck = createDeck();
  trumpCard = deck[0];
  trumpSuit = trumpCard.suit;
  table = [];
  attackerIdx = 0;
  defenderIdx = players.length > 1 ? 1 : 0;
  winner = null;

  for (const p of players) {
    p.hand = [];
  }

  if (players.length >= 2) {
    status = 'playing';
    dealCards();
  } else {
    status = 'waiting';
  }
}

function dealCards() {
  const order = [attackerIdx, defenderIdx];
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
  const p0Empty = players[0].hand.length === 0;
  const p1Empty = players[1].hand.length === 0;
  if (p0Empty || p1Empty) {
    status = 'finished';
    if (p0Empty && p1Empty) winner = 'Ничья';
    else winner = p0Empty ? (players[0].name || 'Игрок 1') : (players[1].name || 'Игрок 2');
  }
}

function sendState() {
  players.forEach((p, idx) => {
    if (!p.ws || p.ws.readyState !== WebSocket.OPEN) return;
    const opp = players[idx === 0 ? 1 : 0];
    p.ws.send(JSON.stringify({
      type: 'state',
      myName: p.name || `Игрок ${idx + 1}`,
      oppName: opp ? (opp.name || `Игрок ${idx === 0 ? 2 : 1}`) : 'Соперник',
      trumpSuit,
      trumpCard,
      deckCount: deck.length,
      myHand: p.hand,
      oppCount: opp ? opp.hand.length : 0,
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
    console.log(`Переподключился игрок ${players[existingIdx].name || clientKey}`);
    if (!trumpCard) initRound();
    sendState();
  } else {
    if (players.length >= 2) {
      ws.send(JSON.stringify({ type: 'error', message: 'Уже играют двое' }));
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
    console.log(`Подключился ${players[idx].name} (всего: ${players.length})`);

    if (players.length === 2) {
      initRound();
    } else {
      status = 'waiting';
      if (!trumpCard) {
        deck = createDeck();
        trumpCard = deck[0];
        trumpSuit = trumpCard.suit;
      }
    }
    sendState();
  }

  ws.on('close', () => {
    const idx = players.findIndex((p) => p.ws === ws);
    if (idx !== -1) {
      console.log(`Отключился ${players[idx].name}`);
      players.splice(idx, 1);
      table = [];
      attackerIdx = 0;
      defenderIdx = 0;
      winner = null;
      status = 'waiting';
      sendState();
    }
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'restart') {
      if (players.length >= 2) {
        initRound();
        sendState();
      }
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
    }

    if (msg.type === 'pass' && playerIdx === attackerIdx) {
      if (table.length === 0 || !table.every((item) => item.defend)) return;
      table = [];
      dealCards();
      checkFinish();
      if (status === 'playing') {
        const prev = attackerIdx;
        attackerIdx = defenderIdx;
        defenderIdx = prev;
      }
      sendState();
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
      sendState();
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Сервер Дурак запущен на порту ${PORT}`);
});
