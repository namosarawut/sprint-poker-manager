const crypto = require('crypto');

const NO_VOTE = '-';
const HIDDEN_VOTE = 'voted';
const MAX_MEMBERS = 500;

/** One poker room. It holds the rules and knows nothing about sockets. */
class Room {
    constructor({ joinId, roomName, links }) {
        this.joinId = joinId;
        this.roomName = roomName;
        this.links = links;
        this.linkRound = links[0];
        this.round = 1;
        this.revealCard = false;
        this.awards = null;
        this.ownerId = null; // who created the room, and gets it back on return
        this.hostId = null;
        this.nextUserId = 1;
        this.voteCount = 0;
        this.users = []; // people with a seat, in the order they joined
        this.members = new Map(); // token -> user, kept so people can come back
        this.emptySince = null;
    }

    addUser({ userName, imgSelect }) {
        const user = {
            userId: this.nextUserId++,
            token: crypto.randomBytes(18).toString('base64url'),
            userName,
            imgSelect,
            vote: NO_VOTE,
            voteOrder: 0,
            round: this.round,
            online: true,
        };
        if (this.members.size >= MAX_MEMBERS) this.forgetOldest();
        this.members.set(user.token, user);
        this.users.push(user);
        this.ownerId ??= user.userId;
        this.seatHost();
        return user;
    }

    /** Brings back someone who dropped out, with their seat, vote and role. */
    restoreUser(token) {
        const user = this.members.get(token);
        if (!user) return null;
        user.online = true;
        if (!this.users.includes(user)) {
            if (user.round !== this.round) this.clearVote(user);
            this.users.push(user);
            this.users.sort((a, b) => a.userId - b.userId);
        }
        if (user.userId === this.ownerId) this.hostId = user.userId;
        this.seatHost();
        return user;
    }

    /** Gives up the seat. The person can still come back with their token. */
    removeUser(user) {
        user.online = false;
        this.users = this.users.filter((other) => other !== user);
        this.ensureHost();
    }

    /** Forgets someone completely, so their token stops working. */
    forgetUser(user) {
        this.removeUser(user);
        this.members.delete(user.token);
    }

    forgetOldest() {
        for (const user of this.members.values()) {
            if (!this.users.includes(user)) return this.members.delete(user.token);
        }
    }

    /** Picks a host only when the last one has left the table. */
    seatHost() {
        if (!this.users.some((user) => user.userId === this.hostId)) this.ensureHost();
    }

    /** Hands the room to whoever is online when the host is not. */
    ensureHost() {
        const host = this.users.find((user) => user.userId === this.hostId);
        if (host && host.online) return false;
        const next = this.users.find((user) => user.online);
        if (!next) return false;
        this.hostId = next.userId;
        return true;
    }

    isHost(user) {
        return user.userId === this.hostId;
    }

    clearVote(user) {
        user.vote = NO_VOTE;
        user.voteOrder = 0;
        user.round = this.round;
    }

    vote(user, vote) {
        if (this.revealCard || user.vote === vote) return false;
        user.vote = vote;
        user.voteOrder = ++this.voteCount;
        return true;
    }

    reveal() {
        if (this.revealCard) return false;
        this.revealCard = true;
        this.awards = this.computeAwards();
        return true;
    }

    startRound(link) {
        this.round += 1;
        this.linkRound = link;
        this.revealCard = false;
        this.awards = null;
        this.voteCount = 0;
        this.users.forEach((user) => this.clearVote(user));
    }

    /**
     * The first person to settle on a number, and whoever is closest to the
     * average. Nobody is closest when everyone agrees.
     */
    computeAwards() {
        const voters = this.users.filter((user) => /^\d+$/.test(user.vote));
        if (voters.length < 2) return null;

        const fastest = voters.reduce((a, b) => (b.voteOrder < a.voteOrder ? b : a));
        const average = voters.reduce((sum, user) => sum + Number(user.vote), 0) / voters.length;
        const distance = (user) => Math.abs(Number(user.vote) - average);
        const best = Math.min(...voters.map(distance));
        const unanimous = voters.every((user) => user.vote === voters[0].vote);
        return {
            fastest: fastest.userId,
            closest: unanimous
                ? []
                : voters.filter((user) => distance(user) - best < 1e-9).map((user) => user.userId),
        };
    }

    /** What everyone in the room may see. Votes stay hidden until the reveal. */
    toPublic() {
        return {
            roomName: this.roomName,
            joinId: this.joinId,
            links: this.links,
            linkRound: this.linkRound,
            round: this.round,
            revealCard: this.revealCard,
            awards: this.awards,
            users: this.users.map((user) => ({
                userId: user.userId,
                userName: user.userName,
                position: this.isHost(user) ? 'host' : 'joiner',
                vote: this.revealCard || user.vote === NO_VOTE ? user.vote : HIDDEN_VOTE,
                imgSelect: user.imgSelect,
                online: user.online,
            })),
        };
    }

    /** What only this person may see: their secret token and their own vote. */
    toSession(user) {
        return { joinId: this.joinId, userId: user.userId, token: user.token, vote: user.vote };
    }
}

module.exports = { Room, NO_VOTE, HIDDEN_VOTE };
