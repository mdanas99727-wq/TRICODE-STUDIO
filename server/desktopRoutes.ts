/**
 * Phase 22 — Server Inspection Routes for Universal Desktop Control.
 *
 * Mount point: /api/desktop
 *
 * Guarantees:
 *   - NEVER exposes an unauthenticated desktop control service.
 *   - Reports actual server host platform honestly — real Windows GUI control
 *     happens strictly on the user's computer via their authenticated Companion Bridge.
 *   - Never fabricates running Windows apps or simulated screenshots.
 */

import { Router, type Request, type Response } from 'express';
import os from 'node:os';
import {
  DESKTOP_MULTI_APP_WORKFLOWS,
  listDesktopAppAdapters,
} from '../src/lib/desktop/index.js';

export function createDesktopRouter(): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, private');
    next();
  });

  // Honest host capability inspection (does NOT expose remote desktop execution!)
  router.get('/capabilities', (_req: Request, res: Response) => {
    const platform = os.platform();
    const isWin = platform === 'win32';
    res.json({
      ok: true,
      serverHost: {
        platform,
        arch: os.arch(),
        totalRamGb: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
        freeRamGb: Number((os.freemem() / 1024 ** 3).toFixed(2)),
      },
      desktopAutomation: {
        availableOnServer: false,
        requiresCompanionBridgeOnWindows: true,
        recommendedBridgeVersion: '3.3.0',
        platformNote: isWin
          ? 'Windows host detected; GUI automation still runs exclusively through the authenticated loopback Companion Bridge.'
          : 'Hosted server is Linux; Windows GUI Automation runs exclusively on your computer via the authenticated Companion Bridge (127.0.0.1).',
      },
    });
  });

  // Extensible application adapter registry & multi-app workflow templates
  router.get('/adapters', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      adapters: listDesktopAppAdapters(),
      workflows: DESKTOP_MULTI_APP_WORKFLOWS,
    });
  });

  return router;
}
