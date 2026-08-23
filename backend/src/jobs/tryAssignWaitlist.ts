import { tryAssignWaitlist } from '../modules/waitlist/service.js';
export const runTryAssignWaitlist = (data:{eventId:string;categoryId:string;excludeEntryId?:string}) => tryAssignWaitlist(data.eventId,data.categoryId,data.excludeEntryId);
