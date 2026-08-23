import { Router } from 'express'; import { requireAuth } from '../../middleware/auth.js'; import { asError } from '../../types.js'; import * as service from './service.js';
export const seatsRouter=Router();
seatsRouter.get('/event/:eventId',requireAuth,async(req,res)=>{try{res.json(await service.seatMap(String(req.params.eventId)));}catch(e){const x=asError(e);res.status(x.status).json({error:x.message});}});
seatsRouter.get('/event/:eventId/availability',requireAuth,async(req,res)=>{try{res.json(await service.availability(String(req.params.eventId)));}catch(e){const x=asError(e);res.status(x.status).json({error:x.message});}});
