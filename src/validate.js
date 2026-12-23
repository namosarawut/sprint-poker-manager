const LIMITS = {
    name: 30,
    roomName: 60,
    links: 100,
    link: 2000,
    usersPerRoom: 50,
    rooms: 5000,
};

const VOTES = new Set(['0', '1', '2', '3', '5', '8', '13', '21', '?', 'coffee']);
const ITEMS = new Set(['paper', 'heart', 'tomato']);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Trimmed text of 1 to max characters, or null. */
const text = (value, max) => {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
};

/** Avatars are numbered pictures, so anything else falls back to the first. */
const avatar = (value) => (/^\d{1,3}$/.test(String(value)) ? String(value) : '1');

/** The issue links, or null. A room without issues has one empty link. */
const links = (value) => {
    if (!Array.isArray(value) || value.length > LIMITS.links) return null;
    if (!value.every((link) => typeof link === 'string' && link.length <= LIMITS.link)) return null;
    return value.length > 0 ? value : [''];
};

module.exports = { LIMITS, VOTES, ITEMS, isObject, text, avatar, links };
