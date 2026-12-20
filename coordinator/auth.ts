import { randomBytes } from 'node:crypto'
import QR from 'qrcode'
import {
  S,
  clock,
  iso,
  hash,
  equal,
  nonce,
  ok,
  deny,
  seal,
  base32,
  password,
  verifyOTP,
  limit,
  activity,
  official,
  label,
} from './core.ts'

const challenges = new Map<string, any>()
export const safeOrigin = (o: string) => {
  const u = new URL(o)
  return u.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
}
function identity(s: any) {
  return s?.user === 'owner' && s.expires > clock() && S.sessions.includes(s)
}
export function session(req: any) {
  const token = /(?:^|; )atc_session=([\w-]{43})(?:;|$)/.exec(req.headers.cookie || '')?.[1]
  return token && S.sessions.find((s) => s.digest === hash(token) && s.expires > clock())
}
function login(ctx: any) {
  const token = nonce()
  S.sessions.push({ user: 'owner', digest: hash(token), expires: clock() + 43200000 })
  ctx.res.setHeader(
    'Set-Cookie',
    'atc_session=' +
      token +
      '; Path=/; Max-Age=43200; SameSite=Lax; HttpOnly' +
      (ctx.origin.startsWith('https:') ? '; Secure' : ''),
  )
  activity('owner', 'login')
  return { ok: true }
}
function challenge(type: string, data: any) {
  for (const [k, v] of challenges) if (v.expires < clock()) challenges.delete(k)
  const ref = nonce()
  challenges.set(ref, { ...data, type, expires: clock() + 180000 })
  return { ref }
}
function take(ref: string, type: string, origin: string) {
  const c = challenges.get(ref)
  challenges.delete(ref)
  deny(c && c.type === type && c.origin === origin && c.expires > clock())
  return c
}
export function reauth(ctx: any) {
  const { session: s, b, ip } = ctx
  deny(identity(s))
  limit('sensitive' + ip, 12, 300000)
  deny(typeof b.otp === 'string' && /^[0-9]{6}$/.test(b.otp) && verifyOTP(b.otp))
}
export function reauthPasswordTOTP(ctx: any) {
  deny(identity(ctx.session))
  limit('worker-approval-password' + ctx.ip, 12, 300000)
  const p = ctx.b.password
  deny(typeof p === 'string' && p.length >= 12 && p.length <= 256)
  const stored = S.owner.credential
  deny(equal(password(p, stored.split('.')[0]), stored))
  reauth(ctx)
}
const checkPassword = (p: any) => {
  ok(typeof p === 'string' && p.length >= 12 && p.length <= 256)
  return password(p)
}
async function provision(user: string) {
  const secret = randomBytes(20).toString('base64'),
    seed = base32(secret)
  const uri = 'otpauth://totp/ATC:' + encodeURIComponent(user) + '?secret=' + seed + '&issuer=ATC'
  return { secret: seal(secret), seed, qr: await QR.toDataURL(uri) }
}
export async function auth(ctx: any) {
  const { b, session: s, origin, ip, action: a } = ctx
  deny(safeOrigin(origin))
  if (a === 'status')
    return {
      setup: !S.owner,
      authenticated: !!identity(s),
      user: S.owner?.user && identity(s) ? S.owner.user : undefined,
    }
  if (a === 'enroll') {
    limit('enroll' + ip, 10, 300000, 900000)
    const setup = S.setup
    deny(!S.owner && setup?.expires > clock() && typeof b.code === 'string' && equal(hash(b.code), setup.digest))
    const user = label.parse(b.username)
    const cred = checkPassword(b.password)
    const t = await provision(user)
    deny(!S.owner && S.setup === setup && setup.expires > clock())
    return {
      ...challenge('register', { user, cred, secret: t.secret, origin, setup }),
      seed: t.seed,
      qr: t.qr,
    }
  }
  if (a === 'register') {
    limit('enroll-finish' + ip, 12, 300000, 900000)
    const c = challenges.get(b.ref)
    deny(
      !S.owner &&
        c?.type === 'register' &&
        c.origin === origin &&
        c.expires > clock() &&
        S.setup === c.setup &&
        S.setup.expires > clock() &&
        typeof b.otp === 'string' &&
        /^[0-9]{6}$/.test(b.otp) &&
        verifyOTP(b.otp, c),
    )
    S.owner = {
      user: c.user,
      credential: c.cred,
      secret: c.secret,
      lastStep: c.lastStep,
      origin,
      created_at: iso(),
    }
    delete S.setup
    S.sessions = []
    challenges.clear()
    official()
    activity('owner', 'enroll')
    return login(ctx)
  }
  if (a === 'password_login') {
    const known = !!S.owner && equal(b.username, S.owner.user)
    if (!known) {
      const key = hash('unknown' + ip),
        r = (S.rates[key] ??= { hits: [], until: 0 })
      if (r.until > clock()) deny(false)
      r.hits = r.hits.filter((t) => t > clock() - 300000)
      r.hits.push(clock())
      if (r.hits.length >= 3) {
        r.until = clock() + 3600000
        activity('system', 'unknown_user_lock')
      }
    }
    if (known)
      try {
        limit('password' + ip, 16, 300000, 600000)
      } catch {
        deny(false)
      }
    const cred = known ? S.owner.credential : hash('dummy') + '.' + '0'.repeat(128)
    const valid = equal(password(String(b.password).slice(0, 256), cred.split('.')[0]), cred)
    deny(known && valid && typeof b.password === 'string' && b.password.length <= 256 && typeof b.otp === 'string' && /^[0-9]{6}$/.test(b.otp) && verifyOTP(b.otp))
    return login(ctx)
  }
  deny(identity(s))
  if (a === 'logout') {
    S.sessions = S.sessions.filter((v) => v !== s)
    return { ok: true }
  }
  if (a === 'password_change') {
    reauth(ctx)
    S.owner.credential = checkPassword(b.password)
    S.sessions = [s]
    challenges.clear()
    return { ok: true }
  }
  if (a === 'totp_start') {
    reauth(ctx)
    const t = await provision(S.owner.user)
    return { ...challenge('totp', { origin, s, secret: t.secret }), qr: t.qr, seed: t.seed }
  }
  if (a === 'totp_finish') {
    const c = take(b.ref, 'totp', origin)
    deny(s === c.s && typeof b.otp === 'string' && /^[0-9]{6}$/.test(b.otp) && verifyOTP(b.otp, c))
    S.owner.secret = c.secret
    S.owner.lastStep = c.lastStep
    S.sessions = [s]
    challenges.clear()
    return { ok: true }
  }
  return null
}
