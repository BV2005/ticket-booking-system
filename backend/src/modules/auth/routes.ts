import { Router } from 'express';
import * as service from './service.js';
import { asError, type AuthRequest } from '../../types.js';
import { requireAuth } from '../../middleware/auth.js';

export const authRouter = Router();
authRouter.post('/register', async (req, res) => { try { res.status(201).json(await service.register(req.body)); } catch (e) { const x = asError(e); res.status(x.status).json({ error: x.message }); } });
authRouter.post('/login', async (req, res) => { try { res.json(await service.login(req.body)); } catch (e) { const x = asError(e); res.status(x.status).json({ error: x.message }); } });
authRouter.get('/me', requireAuth, async (req: AuthRequest, res) => { try { res.json(await service.me(req.user!.id)); } catch (e) { const x = asError(e); res.status(x.status).json({ error: x.message }); } });
