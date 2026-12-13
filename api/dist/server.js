import { createApplication } from "./app.js";
import { getConfig } from "./config.js";
const config = getConfig();
const { server, db, closeLiveUpdates, stopScheduler } = await createApplication(config);
server.on('error', (error) => {
    console.error(`API failed to start: ${error.message}`);
    db.close();
    process.exitCode = 1;
});
server.listen(config.port, config.host, () => {
    console.log(`UC API ready at http://${config.host}:${config.port} (shared SQLite, Phase 6)`);
});
let closing = false;
function shutdown() {
    if (closing)
        return;
    closing = true;
    stopScheduler();
    closeLiveUpdates();
    server.close(() => { db.close(); });
    server.closeIdleConnections();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
