import { hashPassword } from "../auth/passwords.js";
import { transaction } from "./connection.js";
export const demoAccounts = {
    customer: { id: 'demo-customer', email: 'customer@uc.demo.test', name: 'Ananya Verma' },
    professional: { id: 'demo-professional', email: 'rahul@uc.demo.test', name: 'Rahul Sharma' },
};
export async function seedDemoData(db, passwords) {
    if (db.prepare('SELECT id FROM seed_runs WHERE id = ?').get('phase-2-demo-v1'))
        return;
    if (Object.values(passwords).some((password) => password.length < 8 || password.length > 128)) {
        throw new Error('Demo seed passwords must contain 8 to 128 characters.');
    }
    const encoded = await Promise.all([hashPassword(passwords.customer), hashPassword(passwords.professional)]);
    const now = Date.now();
    const at = (deltaMinutes) => new Date(now + deltaMinutes * 60_000).toISOString();
    transaction(db, () => {
        for (const [index, account] of Object.values(demoAccounts).entries()) {
            const existing = db.prepare('SELECT id FROM users WHERE normalised_email = ?').get(account.email);
            if (existing && existing.id !== account.id)
                throw new Error('Reserved demo identity already exists. Use a separate demo database.');
            db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
                .run(account.id, index === 0 ? 'customer' : 'professional', account.name, account.email, encoded[index] ?? '', at(0));
        }
        db.prepare('INSERT INTO customer_profiles(user_id) VALUES (?) ON CONFLICT DO NOTHING').run(demoAccounts.customer.id);
        for (const [id, userId, name] of [
            ['primary-professional', demoAccounts.professional.id, 'Rahul Sharma'],
            ['replacement-on-time', null, 'Amit Kumar'],
            ['replacement-later', null, 'Imran Khan'],
        ]) {
            db.prepare('INSERT INTO providers VALUES (?, ?, ?, 1) ON CONFLICT(id) DO NOTHING').run(id ?? '', userId ?? null, name ?? '');
            db.prepare('INSERT INTO provider_services VALUES (?, ?) ON CONFLICT DO NOTHING').run(id ?? '', 'ac-service');
            db.prepare('INSERT INTO provider_service_areas VALUES (?, ?) ON CONFLICT DO NOTHING').run(id ?? '', 'saket-demo');
        }
        const samples = [
            { id: 'demo-completed-1', minute: -21 * 1440, lifecycle: 'completed', state: 'completed' },
            { id: 'demo-completed-2', minute: -14 * 1440, lifecycle: 'completed', state: 'completed' },
            { id: 'demo-completed-3', minute: -7 * 1440, lifecycle: 'completed', state: 'completed' },
            { id: 'demo-cancelled', minute: -3 * 1440, lifecycle: 'cancelled_by_customer', state: 'cancelled_by_provider' },
            { id: 'demo-upcoming', minute: 120, lifecycle: 'confirmed', state: 'accepted' },
            { id: 'demo-request', minute: 300, lifecycle: 'pending_provider', state: 'offered' },
        ];
        for (const sample of samples) {
            const start = at(sample.minute);
            const end = at(sample.minute + 60);
            const assignmentId = `${sample.id}-assignment`;
            const reason = sample.state === 'cancelled_by_provider' ? 'The professional was unavailable due to a transport disruption.' : null;
            const active = sample.state === 'accepted' || sample.state === 'offered';
            db.prepare(`INSERT INTO bookings(id,customer_id,service_id,address_snapshot,service_area_id,
        scheduled_start_at,scheduled_end_at,lifecycle,price_minor,currency,created_at)
        VALUES (?, ?, 'ac-service', ?, 'saket-demo', ?, ?, ?, 59900, 'INR', ?)`)
                .run(sample.id, demoAccounts.customer.id, JSON.stringify({ line1: 'H37, Block H, Saket', city: 'New Delhi', postalCode: '110017' }), start, end, sample.lifecycle, at(sample.minute - 1440));
            db.prepare(`INSERT INTO booking_schedule_history VALUES (?, 1, ?, ?, 'demo_fixture', ?, ?)`)
                .run(sample.id, start, end, demoAccounts.customer.id, at(sample.minute - 1440));
            db.prepare(`INSERT INTO assignments(id,booking_id,provider_id,schedule_revision,state,offered_at,
        accepted_at,ended_at,end_reason_code,customer_visible_reason)
        VALUES (?, ?, 'primary-professional', 1, ?, ?, ?, ?, ?, ?)`)
                .run(assignmentId, sample.id, sample.state, at(sample.minute - 1440), sample.state === 'offered' ? null : at(sample.minute - 1400), active ? null : end, reason ? 'transport_disruption' : null, reason);
            if (active) {
                db.prepare('UPDATE bookings SET active_assignment_id = ? WHERE id = ?').run(assignmentId, sample.id);
                db.prepare('INSERT INTO reservations VALUES (?, ?, ?, ?, ?, ?, ?)')
                    .run(`${sample.id}-reservation`, sample.id, assignmentId, 'primary-professional', start, end, 'active');
            }
            const message = reason ?? (sample.lifecycle === 'completed' ? 'Service completed.' : 'Sample appointment created for the local demo.');
            db.prepare(`INSERT INTO domain_events VALUES (?, ?, 1, 'system', NULL, NULL, ?, ?, ?)`)
                .run(`${sample.id}-event`, sample.id, sample.lifecycle === 'completed' ? 'service_completed' : reason ? 'provider_cancelled' : 'demo_booking_created', active ? at(0) : end, JSON.stringify({ message }));
        }
        db.prepare('INSERT INTO seed_runs VALUES (?, ?)').run('phase-2-demo-v1', at(0));
    });
}
