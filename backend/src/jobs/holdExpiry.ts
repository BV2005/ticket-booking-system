import { releaseExpiredHolds, releaseHold } from '../modules/bookings/service.js';
export const runHoldExpirySweep = () => releaseExpiredHolds();
export const releaseExpiredHold = (holdId:string) => releaseHold(holdId);
