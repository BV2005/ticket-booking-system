import { expireStaleWaitlistEntries } from '../modules/waitlist/service.js';
export const runExpireStaleWaitlist = () => expireStaleWaitlistEntries();
