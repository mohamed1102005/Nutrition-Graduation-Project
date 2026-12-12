// app.js — Express application setup.
// We keep this separate from index.js so tests can import the app
// without actually starting a server on a port.

import dotenv from 'dotenv'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'

const __dirname = dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: join(__dirname, '../.env') })
import express from 'express'
import cors from 'cors'
import { errorHandler } from './middleware/errorHandler.js'
import { parseTrustProxy } from './utils/rateLimit.js'

const app = express()
app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY)) // TRUST_PROXY (see parseTrustProxy); off by default

// Allow requests from the Vite dev server (and future production origin).
// The CLIENT_ORIGIN env var is set in .env; CORS will block any other origin.
// In development any localhost port is fine (Vite may pick 8443, 5173, 5174 ...), and so is any
// private-network address (192.168.x.x, 10.x.x.x, 172.16-31.x.x), because Vite listens on 0.0.0.0 and the
// app is often opened from a phone or another machine through the LAN IP.
// In production only CLIENT_ORIGIN is allowed.
const LOCAL_ORIGIN =
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2})(:\d+)?$/
const isLocalOrigin = (o) => LOCAL_ORIGIN.test(o)
app.use(
  cors({
    origin: (origin, cb) => {
      const allowed =
        !origin || origin === process.env.CLIENT_ORIGIN || (process.env.NODE_ENV !== 'production' && isLocalOrigin(origin))
      cb(null, allowed)
    },
  })
)

// Parse incoming JSON bodies so route handlers can read req.body.
app.use(express.json())

// ── Health check ────────────────────────────────────────────────────────────
// The front end (and any CI check) can hit GET /api/health to confirm the
// server is alive without needing auth or a database query.
app.get('/api/health', (_req, res) => {
  res.json({ data: { status: 'ok' } })
})

// ── Route mounting ──────────────────────────────────────────────────────────
import authRoutes from './routes/auth.js'
import profileRoutes from './routes/profile.js'
import specialistPortalRoutes from './routes/specialistPortal.js'
import specialistsRoutes from './routes/specialists.js'
import specialistApplicationRoutes from './routes/specialistApplication.js'
import bookingsRoutes from './routes/bookings.js'
import sessionsRoutes from './routes/sessions.js'
import dashboardRoutes from './routes/dashboard.js'
import plansRoutes from './routes/plans.js'
import completionsRoutes from './routes/completions.js'
import progressRoutes from './routes/progress.js'
import aiRoutes from './routes/ai.js'
import checkoutRoutes from './routes/checkout.js'
import adminRoutes from './routes/admin.js'
import financeRoutes from './routes/finance.js'
import supportRoutes from './routes/support.js'
import orgRoutes from './routes/org.js'
import myRoutes from './routes/my.js'
import analyticsRoutes from './routes/analytics.js'

import notificationsRoutes from './routes/notifications.js'
import accountRoutes from './routes/account.js'

app.use('/api/notifications', notificationsRoutes)
app.use('/api/account', accountRoutes)
app.use('/api/auth', authRoutes)
app.use('/api/profile', profileRoutes)
app.use('/api/specialist', specialistPortalRoutes)
app.use('/api/specialists', specialistsRoutes)
app.use('/api/specialist-application', specialistApplicationRoutes)
app.use('/api/bookings', bookingsRoutes)
app.use('/api/sessions', sessionsRoutes)
app.use('/api/dashboard', dashboardRoutes)
app.use('/api/plans', plansRoutes)
app.use('/api/completions', completionsRoutes)
app.use('/api/progress', progressRoutes)
app.use('/api/ai', aiRoutes)
app.use('/api/checkout', checkoutRoutes)
app.use('/api/admin', adminRoutes)
app.use('/api/finance', financeRoutes)
app.use('/api/support', supportRoutes)
app.use('/api/org', orgRoutes)
app.use('/api/my', myRoutes)
app.use('/api/analytics', analyticsRoutes)

// ── 404 catch-all ───────────────────────────────────────────────────────────
// Any request that reaches here didn't match a real route.
app.use((_req, res) => {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found.' } })
})

// ── Global error handler ────────────────────────────────────────────────────
// Must be registered AFTER all routes. Express recognises error-handling
// middleware by its 4-argument signature: (err, req, res, next).
app.use(errorHandler)

export default app

