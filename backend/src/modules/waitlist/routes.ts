import { Router } from 'express'; import { requireAuth } from '../../middleware/auth.js'; import { allowRoles } from '../../middleware/roles.js'; import { asError,type AuthRequest } from '../../types.js'; import * as service from './service.js';
export const waitlistRouter=Router(); waitlistRouter.use(requireAuth,allowRoles('customer'));
waitlistRouter.post('/',async(req:AuthRequest,res)=>{try{res.status(201).json(await service.joinWaitlist(req.user!.id,req.body));}catch(e){const x=asError(e);res.status(x.status).json({error:x.message});}});
waitlistRouter.get('/me',async(req:AuthRequest,res)=>{try{res.json(await service.myWaitlist(req.user!.id));}catch(e){const x=asError(e);res.status(x.status).json({error:x.message});}});
waitlistRouter.delete('/:id',async(req:AuthRequest,res)=>{try{res.json(await service.leaveWaitlist(req.user!.id,String(req.params.id)));}catch(e){const x=asError(e);res.status(x.status).json({error:x.message});}});
