import type { DatabaseSync } from 'node:sqlite';
import type { BookingDetail, BookingSummary, CustomerProfile, SessionUser } from '../../../../packages/contracts/dist/index.js';
import { ApiError } from '../application/errors.ts';

export function getProfile(db: DatabaseSync, user: SessionUser): CustomerProfile {
  const row = db.prepare('SELECT phone FROM customer_profiles WHERE user_id = ?').get(user.id);
  const phone = typeof row?.phone === 'string' ? row.phone : null;
  return {
    displayName: user.displayName, email: user.email,
    maskedPhone: phone ? `••••••${phone.slice(-4)}` : null,
    completedServiceCount: Number(db.prepare("SELECT COUNT(*) AS count FROM bookings WHERE customer_id = ? AND lifecycle = 'completed'").get(user.id)?.count ?? 0),
  };
}

export function readBookings(db: DatabaseSync, user: SessionUser, bookingId?: string): BookingDetail[] {
  const providerView = user.role === 'professional';
  if (providerView && !user.providerId) return [];
  const params: string[] = [providerView ? user.providerId ?? '' : user.id];
  if (bookingId) params.push(bookingId);
  const rows = db.prepare(`SELECT b.id, b.version, b.schedule_revision AS scheduleRevision, b.active_assignment_id AS activeAssignmentId, b.scheduled_start_at AS startAt, b.scheduled_end_at AS endAt,
    b.lifecycle, b.price_minor AS priceMinor, b.currency, b.address_snapshot, b.service_started_at, b.service_completed_at,
    s.name AS serviceName, ar.name AS serviceArea, u.display_name AS customerName,
    a.id AS assignmentId, a.version AS assignmentVersion, a.state AS assignmentState, a.eta_at AS etaAt,
    a.eta_revision, a.arrival_reported_at, a.check_in_response_at,
    a.customer_visible_reason AS reason, p.name AS professionalName
    FROM bookings b JOIN services s ON s.id = b.service_id
    JOIN service_areas ar ON ar.id = b.service_area_id JOIN users u ON u.id = b.customer_id
    LEFT JOIN assignments a ON a.id = (
      SELECT candidate.id FROM assignments candidate WHERE candidate.booking_id = b.id
      ${providerView ? 'AND candidate.provider_id = ?' : ''}
      ORDER BY (candidate.state IN ('offered','accepted')) DESC, candidate.schedule_revision DESC,
        candidate.offered_at DESC, candidate.id DESC LIMIT 1
    )
    LEFT JOIN providers p ON p.id = a.provider_id
    WHERE ${providerView ? 'a.id IS NOT NULL' : 'b.customer_id = ?'}
    ${bookingId ? 'AND b.id = ?' : ''} ORDER BY b.scheduled_start_at DESC`).all(...params);
  return rows.map((row) => {
    const parsed: unknown = JSON.parse(String(row.address_snapshot));
    const address = parsed && typeof parsed === 'object' ? Object.values(parsed).filter((value) => typeof value === 'string').join(', ') : '';
    const history = bookingId ? db.prepare('SELECT type, occurred_at AS occurredAt, payload FROM domain_events WHERE booking_id = ? ORDER BY occurred_at, rowid').all(String(row.id)).map((event) => {
      const payload: unknown = JSON.parse(String(event.payload));
      return { type: String(event.type), occurredAt: String(event.occurredAt), message: payload && typeof payload === 'object' && 'message' in payload && typeof payload.message === 'string' ? payload.message : null };
    }) : [];
    return {
      id: String(row.id), version: Number(row.version), scheduleRevision: Number(row.scheduleRevision), activeAssignmentId: typeof row.activeAssignmentId === 'string' ? row.activeAssignmentId : null, serviceName: String(row.serviceName), startAt: String(row.startAt), endAt: String(row.endAt),
      lifecycle: row.lifecycle as BookingSummary['lifecycle'], priceMinor: Number(row.priceMinor), currency: 'INR',
      serviceArea: String(row.serviceArea), customerName: String(row.customerName), address, history,
      serviceStartedAt: typeof row.service_started_at === 'string' ? row.service_started_at : null,
      serviceCompletedAt: typeof row.service_completed_at === 'string' ? row.service_completed_at : null,
      scheduleHistory: bookingId ? db.prepare(`SELECT schedule_revision AS revision, starts_at AS startAt, ends_at AS endAt, reason
        FROM booking_schedule_history WHERE booking_id = ? ORDER BY schedule_revision`).all(String(row.id)).map((item) => ({ ...item })) as unknown as BookingDetail['scheduleHistory'] : [],
      decisions: bookingId ? db.prepare(`SELECT type, assignment_id AS assignmentId, schedule_revision AS scheduleRevision,
        eta_revision AS etaRevision, created_at AS createdAt FROM customer_decisions WHERE booking_id = ? ORDER BY created_at, rowid`).all(String(row.id)).map((item) => ({ ...item })) as unknown as BookingDetail['decisions'] : [],
      supportRequests: bookingId && !providerView ? db.prepare(`SELECT id, channel, state, created_at AS createdAt FROM support_requests
        WHERE booking_id = ? AND customer_id = ? ORDER BY created_at, rowid`).all(String(row.id), user.id).map((support) => ({ ...support, simulated: true })) as unknown as BookingDetail['supportRequests'] : [],
      assignment: row.assignmentId ? {
        id: String(row.assignmentId), version: Number(row.assignmentVersion), professionalName: String(row.professionalName),
        state: row.assignmentState as NonNullable<BookingSummary['assignment']>['state'],
        etaAt: typeof row.etaAt === 'string' ? row.etaAt : null, reason: typeof row.reason === 'string' ? row.reason : null,
        etaRevision: Number(row.eta_revision),
        arrivalReportedAt: typeof row.arrival_reported_at === 'string' ? row.arrival_reported_at : null,
        checkInResponseAt: typeof row.check_in_response_at === 'string' ? row.check_in_response_at : null,
      } : null,
    };
  });
}

export function getBooking(db: DatabaseSync, user: SessionUser, bookingId: string): BookingDetail {
  const booking = readBookings(db, user, bookingId)[0];
  if (!booking) throw new ApiError(404, 'NOT_FOUND', 'Appointment not found.');
  return booking;
}

export function listBookings(db: DatabaseSync, user: SessionUser): BookingSummary[] {
  return readBookings(db, user).map(({ address: _address, history: _history, scheduleHistory: _schedules, decisions: _decisions,
    supportRequests: _support, serviceStartedAt: _started, serviceCompletedAt: _completed, ...summary }) => summary);
}
