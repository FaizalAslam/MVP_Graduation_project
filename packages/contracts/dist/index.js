/** PRD 5.3 / R08-R15. Minutes are relative to the scheduled start, never an ETA. */
export const APPOINTMENT_POLICY = Object.freeze({
    timeZone: 'Asia/Kolkata',
    firstPromptBeforeMinutes: 60,
    requiredCheckInBeforeMinutes: 50,
    reminderBeforeMinutes: 45,
    humanEscalationBeforeMinutes: 40,
    callAttemptsBeforeMinutes: [40, 38, 36],
    unansweredCallsRequired: 3,
    simulatedCallDurationMinutes: 1,
    uncertaintyNoticeBeforeMinutes: 15,
    replacementMaxDelayMinutes: 15,
});
export const DECLINE_REASONS = {
    transport_disruption: 'Transport disruption',
    equipment_issue: 'Equipment issue',
    emergency: 'Emergency',
    previous_service_overran: 'Previous service overran',
    other: 'Other',
};
