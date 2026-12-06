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

const deck = createDeck();
const trumpCard = deck[0];
const trumpSuit = trumpCard.suit;
const players = [];
let table = [];
let attackerIdx = 0;
let defenderIdx = 1;
let status = 'waiting';
let winner = null;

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
    else winner = p0Empty ? 'Игрок 1' : 'Игрок 2';
  }
}

function sendState() {
  players.forEach((p, idx) => {
    if (p.ws.readyState !== WebSocket.OPEN) return;
    const opp = players[idx === 0 ? 1 : 0];
    p.ws.send(JSON.stringify({
      type: 'state',
      myName: `Игрок ${idx + 1}`,
      trumpSuit,
      trumpCard,
      deckCount: deck.length,
      myHand: p.hand,
      oppCount: opp ? opp.hand.length : 0,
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

wss.on('connection', (ws) => {
  if (players.length >= 2) {
    ws.send(JSON.stringify({ type: 'error', message: 'Уже играют двое' }));
    ws.close();
    return;
  }

  const idx = players.length;
  players.push({ ws, hand: [] });
  console.log(`Подключился Игрок ${idx + 1}`);

  if (players.length === 2) {
    status = 'playing';
    dealCards();
  }
  sendState();

  ws.on('message', (raw) => {
    if (status !== 'playing') return;
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'attack' && idx === attackerIdx) {
      const defender = players[defenderIdx];
      if (table.length >= defender.hand.length) return;

      const p = players[idx];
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

    if (msg.type === 'defend' && idx === defenderIdx) {
      const pair = table.find((item) => !item.defend);
      if (!pair) return;

      const p = players[idx];
      const pos = p.hand.findIndex((c) => c.id === msg.cardId);
      if (pos === -1) return;
      const card = p.hand[pos];

      if (!canBeat(pair.attack, card, trumpSuit)) return;

      p.hand.splice(pos, 1);
      pair.defend = card;
      sendState();
    }

    if (msg.type === 'pass' && idx === attackerIdx) {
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

    if (msg.type === 'take' && idx === defenderIdx) {
      if (table.length === 0) return;
      const p = players[idx];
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
