import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AvailabilityResponse, BookableService, CatalogueResponse, ServiceArea } from '../../../../packages/contracts/dist/index.js';
import { ApiError } from './errors.ts';
import { bookingDates, clockNow } from './clock.ts';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function catalogue(db: DatabaseSync): CatalogueResponse {
  const nowAt = clockNow(db);
  return {
    services: db.prepare(`SELECT id, name, duration_minutes AS durationMinutes, price_minor AS priceMinor,
      currency, quote_version AS quoteVersion FROM services ORDER BY id`).all() as unknown as BookableService[],
    areas: db.prepare('SELECT id, name FROM service_areas ORDER BY id').all() as unknown as ServiceArea[],
    nowAt, dates: bookingDates(nowAt), timeZone: 'Asia/Kolkata',
  };
}

/** Rolling demo capacity, never a source of real-world availability. Existing blocks are preserved. */
export function seedBookableAvailability(db: DatabaseSync): void {
  const primary = db.prepare("SELECT id FROM providers WHERE id = 'primary-professional' AND user_id IS NOT NULL").get();
  if (!primary) return;
  const insert = db.prepare(`INSERT INTO provider_availability(id, provider_id, starts_at, ends_at)
    VALUES (?, 'primary-professional', ?, ?) ON CONFLICT(id) DO NOTHING`);
  for (const day of bookingDates(clockNow(db))) {
    insert.run(`primary-day-${day}`, new Date(`${day}T09:00:00+05:30`).toISOString(), new Date(`${day}T19:00:00+05:30`).toISOString());
  }
}

export interface AvailabilityOptions { excludeBookingId?: string; includeDemoActors?: boolean; durationMinutes?: number }
export function availability(db: DatabaseSync, serviceId: string, areaId: string, date: string, options: AvailabilityOptions = {}): AvailabilityResponse {
  const cat = catalogue(db);
  if (!cat.dates.includes(date)) throw new ApiError(400, 'INVALID_DATE', 'Choose a date within the next 14 days (IST).');
  const service = cat.services.find((item) => item.id === serviceId);
  const area = cat.areas.find((item) => item.id === areaId);
  if (!service || !area) throw new ApiError(400, 'UNSUPPORTED_SERVICE_AREA', 'Choose a supported service and area.');
  if (options.durationMinutes) service.durationMinutes = options.durationMinutes;
  const start = Date.parse(`${date}T00:00:00+05:30`);
  const end = start + 86400_000;
  const blocks = db.prepare(`SELECT av.*, p.name, COALESCE((SELECT travel_minutes FROM replacement_provider_settings WHERE provider_id = p.id),0) AS travelMinutes FROM provider_availability av
    JOIN providers p ON p.id = av.provider_id
    JOIN provider_services ps ON ps.provider_id = p.id AND ps.service_id = ?
    JOIN provider_service_areas pa ON pa.provider_id = p.id AND pa.service_area_id = ?
    WHERE ${options.includeDemoActors ? '1 = 1' : 'p.user_id IS NOT NULL'} AND NOT EXISTS (SELECT 1 FROM replacement_provider_settings disabled WHERE disabled.provider_id = p.id AND disabled.enabled = 0) AND av.starts_at < ? AND av.ends_at > ? ORDER BY av.starts_at, av.id`)
    .all(serviceId, areaId, new Date(end).toISOString(), new Date(start).toISOString());
  const slots: AvailabilityResponse['slots'] = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    const buffer = Number(block.travel_buffer_minutes) * 60_000;
    const duration = service.durationMinutes * 60_000;
    const lower = Math.max(start, Date.parse(String(block.starts_at)) + buffer);
    const upper = Math.min(end, Date.parse(String(block.ends_at)) - buffer);
    // Half-hour starts; a reservation also occupies both configured travel buffers.
    for (let at = Math.ceil(lower / 1800_000) * 1800_000; at + duration <= upper; at += 1800_000) {
      if (at <= Date.parse(cat.nowAt) || at < Date.parse(cat.nowAt) + Number(block.travelMinutes) * 60_000) continue;
      const startAt = new Date(at).toISOString();
      const endAt = new Date(at + duration).toISOString();
      const conflict = db.prepare(`SELECT id FROM reservations WHERE provider_id = ? AND status = 'active'
        AND starts_at < ? AND ends_at > ? AND booking_id != ? LIMIT 1`).get(String(block.provider_id), new Date(at + duration + buffer).toISOString(), new Date(at - buffer).toISOString(), options.excludeBookingId ?? '');
      const identity = `${block.provider_id}:${startAt}`;
      if (conflict || seen.has(identity)) continue;
      seen.add(identity);
      slots.push({
        id: hash([serviceId, areaId, block.id, startAt]),
        version: hash([block.id, block.version, block.starts_at, block.ends_at, block.travel_buffer_minutes, service.durationMinutes]),
        startAt, endAt, professionalName: String(block.name),
      });
    }
  }
  return { service, area, nowAt: cat.nowAt, date, timeZone: 'Asia/Kolkata', slots: slots.sort((a, b) => a.startAt.localeCompare(b.startAt)) };
}

/** Opaque public slot IDs do not let callers select arbitrary providers or start times. */
export function resolveSlot(db: DatabaseSync, input: { serviceId: string; serviceAreaId: string; date: string; slotId: string; slotVersion: string }, options: AvailabilityOptions = {}) {
  const result = availability(db, input.serviceId, input.serviceAreaId, input.date, options);
  const slot = result.slots.find((candidate) => candidate.id === input.slotId);
  if (!slot) throw new ApiError(409, 'SLOT_UNAVAILABLE', 'That appointment is no longer available. Choose another time.');
  if (slot.version !== input.slotVersion) throw new ApiError(409, 'SLOT_CHANGED', 'Availability changed. Review the available times and choose again.');
  const blocks = db.prepare(`SELECT av.* FROM provider_availability av JOIN providers p ON p.id = av.provider_id
    JOIN provider_services ps ON ps.provider_id = p.id AND ps.service_id = ?
    JOIN provider_service_areas pa ON pa.provider_id = p.id AND pa.service_area_id = ?
    WHERE ${options.includeDemoActors ? '1 = 1' : 'p.user_id IS NOT NULL'} AND av.starts_at <= ? AND av.ends_at >= ? ORDER BY av.id`)
    .all(input.serviceId, input.serviceAreaId, slot.startAt, slot.endAt);
  const block = blocks.find((candidate) => hash([input.serviceId, input.serviceAreaId, candidate.id, slot.startAt]) === slot.id);
  if (!block) throw new ApiError(409, 'SLOT_UNAVAILABLE', 'That appointment is no longer available. Choose another time.');
  const buffer = Number(block.travel_buffer_minutes) * 60_000;
  return { slot, service: result.service, providerId: String(block.provider_id),
    reservedStart: new Date(Date.parse(slot.startAt) - buffer).toISOString(),
    reservedEnd: new Date(Date.parse(slot.endAt) + buffer).toISOString() };
}
