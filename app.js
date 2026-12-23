const { createPokerServer } = require('./src/server');

// Render sets PORT.
const PORT = process.env.PORT || 10000;
const { server, close } = createPokerServer();

server.listen(PORT, () => console.log(`Server is running on port ${PORT}`));

// Render sends SIGTERM before it replaces the process on a deploy.
for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => close().then(() => process.exit(0)));
}
