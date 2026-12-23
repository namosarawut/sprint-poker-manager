# Sprint Poker server

The Socket.IO server behind [Sprint Poker](https://github.com/namosarawut/sprint-poker). Rooms live in memory, so a restart ends them.

```
npm install
npm run dev   # port 10000, or PORT
npm test
```

`GET /health` returns the status and the number of open rooms.

## Messages from the browser

Who sent a message comes from the connection, not from the message.

| Event | Payload | Who |
|---|---|---|
| `createRoom` | `userName`, `roomName`, `links`, `imgSelect` | anyone |
| `joinRoom` | `joinId`, `name`, `imgSelect` | anyone |
| `rejoinRoom` | `joinId`, `token` | someone who was in the room |
| `vote` | `vote` | people in the room, before the reveal |
| `revealCards` | none (`{}`) | host |
| `nextRound` | `nextRoundLink` | host |
| `throwItem` | `targetUserId`, `item` (`paper`, `heart`, `tomato`) | people in the room |
| `nudge` | `targetUserId` | people in the room, before the target has voted |

## Messages to the browser

| Event | Payload |
|---|---|
| `session` | `joinId`, `userId`, `token`, `vote`: only for you, and needed for `rejoinRoom` |
| `roomCreated`, `updateRoom` | the room; votes read `voted` until the reveal, then come with `awards` |
| `itemThrown`, `nudged` | `fromUserId`, `toUserId` (and `item`) |
| `roomError` | `code`: `ROOM_NOT_FOUND`, `ROOM_FULL`, `SERVER_FULL`, `NOT_IN_ROOM`, `HOST_ONLY`, `REPLACED`, `BAD_REQUEST`, `SERVER_ERROR` |

Someone who disconnects keeps their seat for 60 seconds, and can come back later for as long as the room exists. The host role moves on after 10 seconds and returns to the person who created the room when they come back. Empty rooms are removed after 30 minutes.
