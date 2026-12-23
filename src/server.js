const crypto = require('crypto');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { Room, NO_VOTE } = require('./room');
const { LIMITS, VOTES, ITEMS, isObject, text, avatar, links } = require('./validate');

const DEFAULTS = {
    hostGraceMs: 10_000, // how long a host may be away before someone takes over
    seatGraceMs: 60_000, // how long an empty chair stays at the table
    emptyRoomMs: 30 * 60_000, // how long an empty room is kept
    sweepMs: 60_000,
    nudgeCooldownMs: 5_000,
    eventsPerSecond: 20,
    throwsPerSecond: 4,
};

function createPokerServer(options = {}) {
    const config = { ...DEFAULTS, ...options };
    const app = express();
    app.disable('x-powered-by');
    const server = http.createServer(app);
    const io = new Server(server, {
        cors: { origin: '*', methods: ['GET', 'POST'] },
        allowEIO3: true, // รองรับ Flutter Web ที่ใช้ socket.io เวอร์ชันเก่า
        maxHttpBufferSize: 256 * 1024,
    });

    /** @type {Map<string, Room>} */
    const rooms = new Map();

    app.get('/', (req, res) => res.send('Sprint Poker Manager API is running!'));
    app.get('/health', (req, res) => res.json({ status: 'ok', rooms: rooms.size, uptime: Math.round(process.uptime()) }));

    const broadcast = (room) => io.to(room.joinId).emit('updateRoom', room.toPublic());
    const fail = (socket, code) => socket.emit('roomError', { code });

    const newJoinId = () => {
        let id;
        do id = `rm${crypto.randomBytes(8).toString('hex')}`;
        while (rooms.has(id));
        return id;
    };

    /** Ties a socket to a person. A second tab with the same token takes over. */
    const attach = (socket, room, user) => {
        const previous = user.socketId && user.socketId !== socket.id && io.sockets.sockets.get(user.socketId);
        if (previous) {
            previous.data.room = null;
            previous.data.user = null;
            previous.leave(room.joinId);
            fail(previous, 'REPLACED');
        }
        clearTimeout(user.hostTimer);
        clearTimeout(user.seatTimer);
        user.socketId = socket.id;
        socket.data.room = room;
        socket.data.user = user;
        room.emptySince = null;
        socket.join(room.joinId);
        socket.emit('session', room.toSession(user));
    };

    const detach = (socket) => {
        const { room, user } = socket.data;
        if (!room) return;
        socket.data.room = null;
        socket.data.user = null;
        user.socketId = null;
        user.online = false;
        socket.leave(room.joinId);
        if (!room.users.some((other) => other.online)) room.emptySince = Date.now();
        broadcast(room);

        user.hostTimer = setTimeout(() => room.ensureHost() && broadcast(room), config.hostGraceMs).unref();
        user.seatTimer = setTimeout(() => {
            room.removeUser(user);
            broadcast(room);
        }, config.seatGraceMs).unref();
    };

    /** Leaves the current room for good, because the person picked another one. */
    const leave = (socket) => {
        const { room, user } = socket.data;
        if (!room) return;
        detach(socket);
        clearTimeout(user.hostTimer);
        clearTimeout(user.seatTimer);
        room.forgetUser(user);
        broadcast(room);
    };

    const sweep = setInterval(() => {
        const now = Date.now();
        for (const [id, room] of rooms) {
            if (room.emptySince !== null && now - room.emptySince >= config.emptyRoomMs) rooms.delete(id);
        }
    }, config.sweepMs).unref();

    /** True while the socket stays under the limit for this kind of event. */
    const allow = (socket, kind, perSecond) => {
        const now = Date.now();
        const limits = (socket.data.limits ??= {});
        const bucket = (limits[kind] ??= { start: now, count: 0 });
        if (now - bucket.start >= 1000) {
            bucket.start = now;
            bucket.count = 0;
        }
        return ++bucket.count <= perSecond;
    };

    io.on('connection', (socket) => {
        /**
         * Registers a handler that a bad or failing message cannot use to stop
         * the server.
         */
        const on = (event, handler) => {
            socket.on(event, (payload) => {
                if (!allow(socket, 'all', config.eventsPerSecond)) return;
                if (!isObject(payload)) return fail(socket, 'BAD_REQUEST');
                try {
                    handler(payload);
                } catch (error) {
                    console.error(`${event} failed:`, error);
                    fail(socket, 'SERVER_ERROR');
                }
            });
        };

        /**
         * Like `on`, for people in a room. Who they are comes from the
         * connection, never from the message.
         */
        const onInRoom = (event, handler) => {
            on(event, (payload) => {
                const { room, user } = socket.data;
                if (!room) return fail(socket, 'NOT_IN_ROOM');
                handler(room, user, payload);
            });
        };

        on('createRoom', (payload) => {
            const userName = text(payload.userName, LIMITS.name);
            const roomName = text(payload.roomName, LIMITS.roomName);
            const roomLinks = links(payload.links);
            if (!userName || !roomName || !roomLinks) return fail(socket, 'BAD_REQUEST');
            if (rooms.size >= LIMITS.rooms) return fail(socket, 'SERVER_FULL');

            leave(socket);
            const room = new Room({ joinId: newJoinId(), roomName, links: roomLinks });
            rooms.set(room.joinId, room);
            attach(socket, room, room.addUser({ userName, imgSelect: avatar(payload.imgSelect) }));
            socket.emit('roomCreated', room.toPublic());
        });

        on('joinRoom', (payload) => {
            const room = rooms.get(payload.joinId);
            if (!room) return fail(socket, 'ROOM_NOT_FOUND');
            const userName = text(payload.name, LIMITS.name);
            if (!userName) return fail(socket, 'BAD_REQUEST');
            if (socket.data.room !== room) {
                if (room.users.length >= LIMITS.usersPerRoom) return fail(socket, 'ROOM_FULL');
                leave(socket);
                attach(socket, room, room.addUser({ userName, imgSelect: avatar(payload.imgSelect) }));
            }
            broadcast(room);
        });

        on('rejoinRoom', (payload) => {
            const room = rooms.get(payload.joinId);
            const user = room && room.restoreUser(payload.token);
            if (!user) return fail(socket, 'ROOM_NOT_FOUND');
            if (socket.data.room !== room) leave(socket);
            attach(socket, room, user);
            broadcast(room);
        });

        onInRoom('vote', (room, user, { vote }) => {
            if (!VOTES.has(vote)) return fail(socket, 'BAD_REQUEST');
            // Changing a hidden vote looks the same to everyone, so only the first is sent.
            const wasVisible = user.vote === NO_VOTE;
            if (room.vote(user, vote) && wasVisible) broadcast(room);
        });

        onInRoom('revealCards', (room, user) => {
            if (!room.isHost(user)) return fail(socket, 'HOST_ONLY');
            if (room.reveal()) broadcast(room);
        });

        onInRoom('nextRound', (room, user, { nextRoundLink }) => {
            if (!room.isHost(user)) return fail(socket, 'HOST_ONLY');
            if (!room.links.includes(nextRoundLink)) return fail(socket, 'BAD_REQUEST');
            room.startRound(nextRoundLink);
            broadcast(room);
        });

        onInRoom('throwItem', (room, user, { targetUserId, item }) => {
            const target = room.users.find((other) => other.userId === targetUserId);
            if (!target || target === user || !ITEMS.has(item)) return;
            if (!allow(socket, 'throw', config.throwsPerSecond)) return;
            io.to(room.joinId).emit('itemThrown', { fromUserId: user.userId, toUserId: target.userId, item });
        });

        onInRoom('nudge', (room, user, { targetUserId }) => {
            const target = room.users.find((other) => other.userId === targetUserId);
            if (!target || target === user || room.revealCard || target.vote !== NO_VOTE) return;
            const now = Date.now();
            if (now - (target.nudgedAt ?? 0) < config.nudgeCooldownMs) return;
            target.nudgedAt = now;
            io.to(room.joinId).emit('nudged', { fromUserId: user.userId, toUserId: target.userId });
        });

        socket.on('disconnect', () => detach(socket));
    });

    const close = () => {
        clearInterval(sweep);
        return new Promise((resolve) => io.close(() => resolve()));
    };

    return { server, io, rooms, close };
}

module.exports = { createPokerServer };
