const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const { createPokerServer } = require('../src/server');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let poker;
let url;
let clients;

const start = async (options) => {
    poker = createPokerServer({ hostGraceMs: 80, seatGraceMs: 250, emptyRoomMs: 300, sweepMs: 50, ...options });
    await new Promise((resolve) => poker.server.listen(0, resolve));
    url = `http://localhost:${poker.server.address().port}`;
};

beforeEach(async () => {
    clients = [];
    await start();
});

afterEach(async () => {
    clients.forEach((client) => client.disconnect());
    await poker.close();
});

/** A connected client that remembers what the server last told it. */
const client = async () => {
    const socket = connect(url, { transports: ['websocket'], reconnection: false, forceNew: true });
    clients.push(socket);
    socket.seen = { errors: [], thrown: [], nudged: [] };
    socket.on('updateRoom', (room) => (socket.seen.room = room));
    socket.on('roomCreated', (room) => (socket.seen.room = room));
    socket.on('session', (session) => (socket.seen.session = session));
    socket.on('roomError', ({ code }) => socket.seen.errors.push(code));
    socket.on('itemThrown', (event) => socket.seen.thrown.push(event));
    socket.on('nudged', (event) => socket.seen.nudged.push(event));
    await new Promise((resolve) => socket.on('connect', resolve));
    return socket;
};

const send = async (socket, event, payload) => {
    socket.emit(event, payload);
    await wait(25);
};

const names = (socket) => socket.seen.room.users.map((user) => user.userName);
const user = (socket, name) => socket.seen.room.users.find((other) => other.userName === name);

const table = async (...guests) => {
    const host = await client();
    await send(host, 'createRoom', { userName: 'Host', roomName: 'Demo', links: ['a', 'b'], imgSelect: '3' });
    const { joinId } = host.seen.session;
    const joined = [];
    for (const name of guests) {
        const guest = await client();
        await send(guest, 'joinRoom', { joinId, name, imgSelect: '2' });
        joined.push(guest);
    }
    return { host, joinId, guests: joined };
};

test('votes stay hidden from everyone until the reveal', async () => {
    const { host, guests: [ann] } = await table('Ann');
    await send(ann, 'vote', { vote: '8' });
    assert.equal(user(host, 'Ann').vote, 'voted');
    assert.equal(user(ann, 'Ann').vote, 'voted');
    assert.equal(JSON.stringify(host.seen.room).includes('token'), false);

    await send(host, 'revealCards', {});
    assert.equal(user(host, 'Ann').vote, '8');
});

test('nobody can vote for someone else, or after the reveal', async () => {
    const { host, guests: [ann] } = await table('Ann');
    await send(ann, 'vote', { userId: host.seen.session.userId, vote: '5' });
    assert.equal(user(host, 'Host').vote, '-');
    await send(host, 'revealCards', {});
    await send(ann, 'vote', { vote: '1' });
    assert.equal(user(host, 'Ann').vote, '5');
});

test('only the host reveals cards and starts rounds', async () => {
    const { host, guests: [ann] } = await table('Ann');
    await send(ann, 'revealCards', {});
    await send(ann, 'nextRound', { nextRoundLink: 'b' });
    assert.deepEqual(ann.seen.errors, ['HOST_ONLY', 'HOST_ONLY']);
    assert.equal(host.seen.room.round, 1);

    await send(host, 'vote', { vote: '3' });
    await send(host, 'revealCards', {});
    await send(host, 'nextRound', { nextRoundLink: 'b' });
    assert.deepEqual([ann.seen.room.round, ann.seen.room.linkRound, ann.seen.room.revealCard], [2, 'b', false]);
    assert.equal(user(ann, 'Host').vote, '-');
});

test('someone who drops out comes back to the same seat and vote', async () => {
    const { host, joinId, guests: [ann] } = await table('Ann', 'Bob');
    await send(ann, 'vote', { vote: '5' });
    const { token, userId } = ann.seen.session;
    ann.disconnect();
    await wait(30);
    assert.equal(user(host, 'Ann').online, false);

    const back = await client();
    await send(back, 'rejoinRoom', { joinId, token });
    assert.deepEqual([back.seen.session.userId, back.seen.session.vote], [userId, '5']);
    assert.equal(user(host, 'Ann').online, true);
    assert.deepEqual(names(host), ['Host', 'Ann', 'Bob']);
});

test('coming back after the seat is gone still works, without an old vote', async () => {
    const { host, joinId, guests: [ann] } = await table('Ann', 'Bob');
    await send(ann, 'vote', { vote: '5' });
    const { token } = ann.seen.session;
    ann.disconnect();
    await wait(320);
    assert.deepEqual(names(host), ['Host', 'Bob']);
    await send(host, 'nextRound', { nextRoundLink: 'b' });

    const back = await client();
    await send(back, 'rejoinRoom', { joinId, token });
    assert.deepEqual(names(host), ['Host', 'Ann', 'Bob']);
    assert.equal(user(host, 'Ann').vote, '-');
});

test('a host who refreshes stays host, and one who is gone hands over', async () => {
    const { host, joinId, guests: [ann] } = await table('Ann');
    const { token } = host.seen.session;
    host.disconnect();
    await wait(30);
    assert.equal(user(ann, 'Host').position, 'host');
    await wait(100);
    assert.equal(user(ann, 'Ann').position, 'host');
    await send(ann, 'revealCards', {});
    assert.equal(ann.seen.room.revealCard, true);

    const back = await client();
    await send(back, 'rejoinRoom', { joinId, token });
    assert.equal(user(ann, 'Host').position, 'host');
    assert.equal(user(ann, 'Ann').position, 'joiner');
});

test('a new person never gets the number of someone still in the room', async () => {
    const { host, joinId, guests: [ann] } = await table('Ann', 'Bob');
    ann.disconnect();
    await wait(320);
    const cat = await client();
    await send(cat, 'joinRoom', { joinId, name: 'Cat', imgSelect: '1' });
    const ids = host.seen.room.users.map((other) => other.userId);
    assert.equal(new Set(ids).size, ids.length);
});

test('bad messages are refused and the server keeps running', async () => {
    const { host } = await table();
    const bad = await client();
    const payloads = [undefined, null, 'x', 5, [], {}, { userName: 'x' }, { userName: 'x', roomName: 'y', links: 'z' },
        { userName: 'x', roomName: 'y', links: [1] }, { joinId: {}, name: 'x' }, { vote: { a: 1 } }];
    for (const event of ['createRoom', 'joinRoom', 'rejoinRoom', 'vote', 'revealCards', 'nextRound', 'throwItem', 'nudge']) {
        for (const payload of payloads) bad.emit(event, payload);
        await wait(1010 / 8);
    }
    await wait(1000);
    await send(host, 'vote', { vote: '5' });
    assert.equal(user(host, 'Host').vote, 'voted');
    assert.equal((await fetch(`${url}/health`)).status, 200);
});

test('unknown rooms and tokens get an answer', async () => {
    const { joinId } = await table();
    const lost = await client();
    await send(lost, 'joinRoom', { joinId: 'nope', name: 'Zed' });
    await send(lost, 'rejoinRoom', { joinId, token: 'nope' });
    assert.deepEqual(lost.seen.errors, ['ROOM_NOT_FOUND', 'ROOM_NOT_FOUND']);
});

test('a second tab takes over from the first', async () => {
    const { host, joinId, guests: [ann] } = await table('Ann');
    const second = await client();
    await send(second, 'rejoinRoom', { joinId, token: ann.seen.session.token });
    assert.deepEqual(ann.seen.errors, ['REPLACED']);
    ann.disconnect();
    await wait(30);
    assert.equal(user(host, 'Ann').online, true);
    assert.equal(names(host).length, 2);
});

test('awards go to the fastest voter and the closest to the average', async () => {
    const { host, guests: [ann, bob] } = await table('Ann', 'Bob');
    const id = (socket) => socket.seen.session.userId;
    await send(ann, 'vote', { vote: '1' });
    await send(bob, 'vote', { vote: '3' });
    await send(host, 'vote', { vote: '8' });
    assert.equal(host.seen.room.awards, null);
    await send(ann, 'vote', { vote: '2' }); // changing a card loses the lead
    await send(host, 'revealCards', {});
    assert.deepEqual(host.seen.room.awards, { fastest: id(bob), closest: [id(bob)] });

    await send(host, 'nextRound', { nextRoundLink: 'a' });
    assert.equal(host.seen.room.awards, null);
    await send(ann, 'vote', { vote: '5' });
    await send(bob, 'vote', { vote: '5' });
    await send(host, 'vote', { vote: 'coffee' });
    await send(host, 'revealCards', {});
    assert.deepEqual(host.seen.room.awards, { fastest: id(ann), closest: [] });
});

test('thrown items reach everyone, within the limit', async () => {
    const { host, guests: [ann] } = await table('Ann');
    const targetUserId = host.seen.session.userId;
    await send(ann, 'throwItem', { targetUserId, item: 'tomato' });
    assert.deepEqual(host.seen.thrown, [{ fromUserId: ann.seen.session.userId, toUserId: targetUserId, item: 'tomato' }]);

    await send(ann, 'throwItem', { targetUserId, item: 'brick' });
    await send(ann, 'throwItem', { targetUserId: ann.seen.session.userId, item: 'heart' });
    assert.equal(host.seen.thrown.length, 1);

    for (let i = 0; i < 10; i++) ann.emit('throwItem', { targetUserId, item: 'heart' });
    await wait(50);
    assert.equal(host.seen.thrown.length, 4);
});

test('a nudge reaches people who have not voted, and not too often', async () => {
    const { host, guests: [ann] } = await table('Ann');
    const targetUserId = ann.seen.session.userId;
    await send(host, 'nudge', { targetUserId });
    await send(host, 'nudge', { targetUserId });
    assert.equal(ann.seen.nudged.length, 1);

    await send(ann, 'vote', { vote: '3' });
    await send(ann, 'nudge', { targetUserId: host.seen.session.userId });
    await send(host, 'nudge', { targetUserId });
    assert.equal(ann.seen.nudged.length, 2);
});

test('empty rooms are removed', async () => {
    const { host } = await table();
    assert.equal(poker.rooms.size, 1);
    host.disconnect();
    await wait(450);
    assert.equal(poker.rooms.size, 0);
});
