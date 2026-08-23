import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { allowRoles } from '../../middleware/roles.js';
import { asError, type AuthRequest } from '../../types.js';
import * as service from './service.js';
export const venuesRouter = Router();
venuesRouter.post('/', requireAuth, allowRoles('admin'), async (req: AuthRequest, res) => { try { res.status(201).json(await service.createVenue(req.user!.id, req.body)); } catch(e) { const x=asError(e); res.status(x.status).json({error:x.message}); } });
venuesRouter.get('/', requireAuth, async (_req, res) => { try { res.json(await service.listVenues()); } catch(e) { const x=asError(e); res.status(x.status).json({error:x.message}); } });
venuesRouter.get('/:id/layout', requireAuth, async (req, res) => { try { res.json(await service.layout(String(req.params.id))); } catch(e) { const x=asError(e); res.status(x.status).json({error:x.message}); } });
