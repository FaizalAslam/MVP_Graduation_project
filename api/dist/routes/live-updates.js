/** Streams carry invalidations only. Reconnect always requests an authoritative snapshot. */
export function createLiveUpdates(db, auth) {
    const clients = new Set();
    function connect(request, response) {
        const session = auth.requireSession(request);
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        response.write('retry: 3000\nevent: snapshot\ndata: {}\n\n');
        const client = { user: session.user, response, valid: () => auth.read(request)?.user.id === session.user.id };
        clients.add(client);
        let last = '';
        // Observe committed scheduler/outbox changes as well as explicit booking commands.
        // The marker is scoped to this actor; payloads contain no private record contents.
        const changes = setInterval(() => {
            try {
                if (!client.valid()) {
                    response.end();
                    return;
                }
                const user = client.user;
                const events = db.prepare(`SELECT COALESCE(MAX(e.rowid),0) AS latest FROM domain_events e
          JOIN bookings b ON b.id = e.booking_id WHERE ${user.role === 'customer' ? 'b.customer_id = ?'
                    : 'EXISTS (SELECT 1 FROM assignments a WHERE a.booking_id = b.id AND a.provider_id = ?)'} `)
                    .get(user.role === 'customer' ? user.id : user.providerId ?? '');
                const inbox = db.prepare(`SELECT COUNT(*) AS n,COALESCE(MAX(rowid),0) AS latest,
          COALESCE(SUM(read_at IS NOT NULL),0) AS reads,COALESCE(SUM(delivery_state = 'inbox_delivered'),0) AS delivered
          FROM notifications WHERE ${user.role === 'customer' ? 'recipient_user_id' : 'recipient_provider_id'} = ?`)
                    .get(user.role === 'customer' ? user.id : user.providerId ?? '');
                const clock = db.prepare('SELECT version FROM demo_clock WHERE singleton = 1').get();
                const marker = JSON.stringify([events, inbox, clock]);
                if (last !== marker)
                    response.write(`id: ${events?.latest ?? 0}\nevent: change\ndata: {}\n\n`);
                last = marker;
            }
            catch {
                response.end();
            }
        }, 750);
        changes.unref();
        const heartbeat = setInterval(() => {
            if (!client.valid()) {
                response.end();
                return;
            }
            response.write(': heartbeat\n\n');
        }, 15_000);
        heartbeat.unref();
        response.on('close', () => { clearInterval(heartbeat); clearInterval(changes); clients.delete(client); });
    }
    function publish(bookingId) {
        const owner = db.prepare('SELECT customer_id FROM bookings WHERE id = ?').get(bookingId);
        const providers = new Set(db.prepare('SELECT provider_id FROM assignments WHERE booking_id = ?').all(bookingId).map((row) => String(row.provider_id)));
        for (const client of clients) {
            if (!client.valid()) {
                client.response.end();
                continue;
            }
            if (client.user.id === owner?.customer_id || (client.user.role === 'professional' && providers.has(client.user.providerId ?? ''))) {
                client.response.write('event: change\ndata: {}\n\n');
            }
        }
    }
    function close() { for (const client of clients)
        client.response.end(); clients.clear(); }
    return { connect, publish, close };
}
