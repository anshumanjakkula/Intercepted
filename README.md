# Intercepted

A real-time hidden-traitor spy game for 6 to 10 players. Everyone plays on their own phone over the same Wi-Fi while a shared big screen runs the room. Inspired by the Byzantine Generals Problem: can a group agree on the truth when some of the messengers are lying?

**🏆 1st place out of 16 teams at the TTKZ Hackathon (November 2026), built by a team of two.**

**Built with:** Node.js, Express, Socket.IO, and plain HTML, CSS and JavaScript

## How the game works

1. The Leader sees the correct safe house: North, South, East or West.
2. The message passes through two secret chains of players. Double Agents can change it along the way.
3. Everyone picks a safe house at the same time. The Agents score if every loyal Agent picks correctly. Otherwise the Double Agents score.
4. Players discuss, then vote on who to burn.

The first side to 3 points wins, with a maximum of 5 rounds. Burning every Double Agent wins the game for the Agents. Games with 8 or more players have two Double Agents.

## How it's built

```
phones (player.html) ─────┐
                          ├── Socket.IO ── server.js ──── game.js
big screen (screen.html) ─┘                connections    rules, timers, scoring
```

The server holds all of the game state. Browsers send it actions and draw whatever view it sends back.

- **Private views:** each player is sent only what they are allowed to see, so active players can't find roles or answers in the browser's developer tools.
- **Signed sessions:** reconnect tokens are signed with HMAC-SHA256, using a random key made each time the server starts.
- **Validated actions:** the server checks game actions against the current phase, turn and player.
- **Rate limiting:** each connection can send 10 messages per second. Anything over that is dropped.
- **Reconnects:** a player who refreshes or loses Wi-Fi returns to the same seat.

## Run it

Requires [Node.js](https://nodejs.org) 18 or newer.

```
npm install
npm start
```

Open http://localhost:3000/screen.html on a laptop. Players on the same Wi-Fi scan the QR code to join.

## Try it without six friends

Start the server with timers running 10 times faster (Mac or Linux):

```
FAST=1 npm start
```

In a second terminal, send in 8 bot players, using the room code from the big screen:

```
node bots.js 8 ROOMCODE
```

Then press **START MISSION** on the big screen.

## Files

| File | What it does |
| --- | --- |
| `server.js` | Web server, live connections, session tokens, rate limiting |
| `game.js` | Game rules, timers, scoring and action checks |
| `bots.js` | Automated players for testing |
| `public/` | Phone and big-screen pages |
