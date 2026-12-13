/** PRD 5.3 / R08-R15. Minutes are relative to the scheduled start, never an ETA. */
export declare const APPOINTMENT_POLICY: Readonly<{
    timeZone: "Asia/Kolkata";
    firstPromptBeforeMinutes: 60;
    requiredCheckInBeforeMinutes: 50;
    reminderBeforeMinutes: 45;
    humanEscalationBeforeMinutes: 40;
    callAttemptsBeforeMinutes: readonly number[];
    unansweredCallsRequired: 3;
    simulatedCallDurationMinutes: 1;
    uncertaintyNoticeBeforeMinutes: 15;
    replacementMaxDelayMinutes: 15;
}>;
export type UserRole = 'customer' | 'professional';
export type BookingLifecycle = 'pending_provider' | 'confirmed' | 'needs_recovery' | 'in_service' | 'completed' | 'cancelled_by_customer';
export type AssignmentState = 'offered' | 'accepted' | 'declined' | 'cancelled_by_provider' | 'unassigned_unresponsive' | 'superseded' | 'completed';
export type CallOutcome = 'scheduled' | 'ringing' | 'unanswered' | 'answered' | 'busy' | 'failed' | 'cancelled';
export interface ServiceSummary {
    id: string;
    name: string;
    durationMinutes: number;
    priceMinor: number;
    currency: 'INR';
}
export interface HealthResponse {
    status: 'ok';
    phase: 6;
    database: {
        status: 'ready';
        schemaVersion: number;
    };
}
export interface FoundationResponse {
    phase: 6;
    timeZone: 'Asia/Kolkata';
    policy: typeof APPOINTMENT_POLICY;
    services: ServiceSummary[];
    capabilities: {
        authentication: true;
        booking: true;
        externalCalls: false;
    };
}
export interface SessionUser {
    id: string;
    role: UserRole;
    displayName: string;
    email: string;
    providerId: string | null;
}
export interface SessionResponse {
    user: SessionUser | null;
    csrfToken: string | null;
}
export interface CustomerProfile {
    displayName: string;
    email: string;
    maskedPhone: string | null;
    completedServiceCount: number;
}
export interface BookingSummary {
    id: string;
    version: number;
    scheduleRevision: number;
    activeAssignmentId: string | null;
    serviceName: string;
    startAt: string;
    endAt: string;
    lifecycle: BookingLifecycle;
    priceMinor: number;
    currency: 'INR';
    serviceArea: string;
    customerName: string;
    assignment: null | {
        id: string;
        version: number;
        professionalName: string;
        state: AssignmentState;
        etaAt: string | null;
        etaRevision: number;
        arrivalReportedAt: string | null;
        checkInResponseAt: string | null;
        reason: string | null;
    };
}
export interface BookableService extends ServiceSummary {
    quoteVersion: number;
}
export interface ServiceArea {
    id: string;
    name: string;
}
export interface CatalogueResponse {
    services: BookableService[];
    areas: ServiceArea[];
    dates: string[];
    nowAt: string;
    timeZone: 'Asia/Kolkata';
}
export interface AvailableSlot {
    id: string;
    version: string;
    startAt: string;
    endAt: string;
    professionalName: string;
}
export interface AvailabilityResponse {
    service: BookableService;
    area: ServiceArea;
    date: string;
    nowAt: string;
    timeZone: 'Asia/Kolkata';
    slots: AvailableSlot[];
}
export declare const DECLINE_REASONS: {
    readonly transport_disruption: "Transport disruption";
    readonly equipment_issue: "Equipment issue";
    readonly emergency: "Emergency";
    readonly previous_service_overran: "Previous service overran";
    readonly other: "Other";
};
export interface BookingDetail extends BookingSummary {
    address: string;
    history: {
        type: string;
        occurredAt: string;
        message: string | null;
    }[];
    serviceStartedAt: string | null;
    serviceCompletedAt: string | null;
    scheduleHistory: {
        revision: number;
        startAt: string;
        endAt: string;
        reason: string;
    }[];
    decisions: {
        type: string;
        assignmentId: string | null;
        scheduleRevision: number;
        etaRevision: number | null;
        createdAt: string;
    }[];
    supportRequests: {
        id: string;
        channel: 'human_chat' | 'human_callback';
        state: 'requested' | 'queued' | 'connected' | 'callback_requested' | 'closed' | 'failed';
        simulated: true;
        createdAt: string;
    }[];
}
export interface AlternativesResponse {
    slots: (AvailableSlot & {
        date: string;
    })[];
    total: number;
    bookingVersion: number;
}
export interface ApiErrorResponse {
    error: {
        code: string;
        message: string;
    };
}
export type { SharedClock, InboxItem, CheckInState, DemoState } from './reliability.js';
export type { ReplacementOfferView, RecoverySnapshot } from './replacements.js';
