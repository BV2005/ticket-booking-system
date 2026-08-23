import type { NextFunction, Response } from 'express';
import type { AuthRequest, Role } from '../types.js';

export const allowRoles = (...roles: Role[]) => (req: AuthRequest, res: Response, next: NextFunction) =>
  req.user && roles.includes(req.user.role) ? next() : res.status(403).json({ error: 'Insufficient role' });
