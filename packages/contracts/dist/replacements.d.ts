export interface ReplacementOfferView {
    id: string;
    providerId: string;
    professionalName: string;
    bookingId: string;
    serviceName: string;
    serviceArea: string;
    durationMinutes: number;
    bookingVersion: number;
    scheduleRevision: number;
    searchId: string;
    searchVersion: number;
    version: number;
    state: 'open' | 'accepted' | 'declined' | 'expired' | 'withdrawn';
    searchState: string;
    startAt: string;
    arrivalAt: string;
    endAt: string;
    expiresAt: string;
}
export interface RecoverySnapshot {
    bookingId: string;
    bookingVersion: number;
    scheduleRevision: number;
    startAt: string;
    nowAt: string;
    lifecycle: string;
    assignmentId: string | null;
    assignmentVersion: number | null;
    professionalName: string | null;
    etaAt: string | null;
    etaRevision: number | null;
    searchState: string | null;
    replacementAssigned: boolean;
    consentRequired: boolean;
    consentAccepted: boolean;
}
