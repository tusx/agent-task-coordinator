import { S, nonce, clock, hash, iso, ok, deny, equal, activity, limit, id, label } from './core.ts'
import { safeOrigin } from './auth.ts'
const scopes = ['atc:read', 'atc:write']
function redirect(s: any, manual = false) {
  ok(typeof s === 'string' && s.length <= 2048 && s.length > 0 && !/[\u0000-\u0020\u007f*#\\]|%2a/i.test(s), 'invalid_redirect_uri')
  let u: URL
  try {
    u = new URL(s)
  } catch {
    ok(false, 'invalid_redirect_uri')
  }
  ok(
    !u.username && !u.password && !!u.hostname &&
      (manual ? u.protocol === 'https:' && u.href === s : safeOrigin(s)) &&
      !['code', 'state', 'error', 'error_description', 'iss'].some((k) => u.searchParams.has(k)),
    'invalid_redirect_uri',
  )
  return s as string
}
const liveGrant = (g: any) => !g.revoked && g.expires > clock()
function available(c: any) {
  return c && !c.revoked_at &&
    (c.kind === 'manual' || c.expires > clock() ||
      S.grants.some((g) => g.client_id === c.client_id && liveGrant(g)))
}
function client(clientId: string, origin: string) {
  return S.clients.find((c) => c.client_id === clientId && c.origin === origin && available(c))
}
// Grant names may be redirect hosts. Only publish owner-supplied labels.
const displayLabel = label.refine(name => !/^(owner|client_[a-f0-9]{32})$/i.test(name))
export function coordinatorName(c: any) {
  const name = c && (c.display_name || (c.kind === 'manual' && c.name))
  if (!name) return
  const parsed = displayLabel.safeParse(name)
  return parsed.success ? parsed.data : undefined
}
export function renameCoordinator(ctx: any) {
  const c = S.clients.find(c => c.client_id === ctx.b.client_id && c.origin === ctx.origin && !c.revoked_at)
  ok(c, 'not_found', 404)
  c.display_name = displayLabel.parse(ctx.b.name)
  activity('owner', 'coordinator_renamed')
  return { ok: true }
}
export function coordinatorClients(origin: string) {
  return S.clients.filter((c) => c.origin === origin).map((c) => {
    const grants = S.grants.filter((g) => g.client_id === c.client_id)
    const seen = grants.map((g) => g.last_seen).filter(Boolean).sort().at(-1)
    return {
      id: c.client_id,
      name: c.display_name || c.name || grants[0]?.name || 'Dynamic client',
      scope: c.scope,
      redirect_uris: c.redirect_uris,
      created_at: c.created_at || grants[0]?.created_at || null,
      last_seen: seen || null,
      kind: c.kind === 'manual' ? 'manual' : 'dynamic',
      status: c.revoked_at ? 'Revoked' : !available(c) ? 'Expired' : grants.some(liveGrant) ? 'Connected' : 'Ready',
    }
  })
}
export function createCoordinatorClient(ctx: any) {
  const { b, origin } = ctx
  const name = label.parse(b.name)
  ok(scopes.includes(b.scope), 'invalid_scope')
  ok(Array.isArray(b.redirect_uris) && b.redirect_uris.length > 0 && b.redirect_uris.length <= 10, 'invalid_redirect_uri')
  const uris = b.redirect_uris.map((s: any) => redirect(s, true))
  ok(new Set(uris).size === uris.length, 'invalid_redirect_uri')
  const client_id = id('client')
  S.clients.push({
    client_id, name, origin, kind: 'manual', created_at: iso(), redirect_uris: uris, scope: b.scope,
    token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  })
  activity('owner', 'coordinator_client_created', client_id)
  return { client_id, name, scope: b.scope, redirect_uris: uris, resource: origin + '/mcp' }
}
export function revokeCoordinatorClient(ctx: any) {
  const c = S.clients.find((c) => c.client_id === ctx.b.client_id && c.origin === ctx.origin)
  ok(c, 'not_found', 404)
  if (!c.revoked_at) {
    c.revoked_at = iso()
    const ids = new Set<string>()
    for (const grant of S.grants)
      if (grant.client_id === c.client_id) {
        grant.revoked = true
        ids.add(grant.id)
      }
    S.access = S.access.filter((x) => !ids.has(x.g))
    S.refresh = S.refresh.filter((x) => !ids.has(x.g))
    S.tickets = S.tickets.filter((x) => x.client_id !== c.client_id)
    activity('owner', 'coordinator_client_revoked', c.client_id)
  }
  return { ok:true }
}
export function consentTicket(ref: string, origin: string) {
  if (typeof ref !== 'string') return null
  const t = S.tickets.find((x) => x.ref === ref && x.pending && x.expires > clock() && x.origin === origin)
  const c = t && client(t.client_id, origin)
  return c ? { scope:t.scope, client:t.client_id, name:c.display_name || c.name || 'Dynamic client',
    redirect_uri:t.redirect_uri, fixed_scope:c.kind === 'manual' } : null
}
function fields(q: any, required: string[]) {
  for (const k of required) ok(typeof q[k] === 'string' && q[k].length > 0 && q[k].length <= 2048)
}
function role(q: any) {
  const list = String(q.scope || scopes[0]).split(' ')
  ok(
    list.every((v) => scopes.includes(v)),
    'invalid_scope',
  )
  return list.includes(scopes[1]) ? scopes[1] : scopes[0]
}
function grant(g: any) {
  const token = nonce(),
    refresh = nonce()
  S.access.push({ g: g.id, digest: hash(token), expires: clock() + 300000 })
  S.refresh.push({ g: g.id, digest: hash(refresh), expires: g.expires })
  return {
    access_token: token,
    token_type: 'Bearer',
    scope: g.scope,
    expires_in: 300,
    refresh_token: refresh,
  }
}
export function revoke(g: any) {
  g.revoked = true
  activity('system', 'revoke', g.id)
}
export function bearer(ctx: any) {
  const m = /^Bearer ([\w-]{43})$/i.exec(ctx.req.headers.authorization || '')
  const t = m && S.access.find((x) => equal(x.digest, hash(m[1])) && x.expires > clock())
  const g =
    t &&
    S.grants.find(
      (x) => x.id === t.g && !x.revoked && x.expires > clock() && x.resource === ctx.origin + '/mcp' && client(x.client_id, ctx.origin),
    )
  const registered=g && client(g.client_id,ctx.origin)
  if (!g || !registered || g.id==='owner' || !scopes.includes(g.scope) ||
      (registered.scope && !registered.scope.split(' ').includes(g.scope))) {
    ctx.res.setHeader(
      'WWW-Authenticate',
      'Bearer resource_metadata="' + ctx.origin + '/.well-known/oauth-protected-resource/mcp"',
    )
    ok(false, 'invalid_token', 401)
  }
  limit('mcp' + g.id, 1200)
  g.last_seen = iso()
  return g
}
export function oauth(ctx: any) {
  const { b: q, origin: o, ip, path: p, req, res, session: s } = ctx
  const resource = o + '/mcp'
  limit('oauth' + ip, 180)
  if (p.startsWith('/.well-known/')) {
    ok(req.method === 'GET')
    if (['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'].includes(p))
      return {
        resource,
        authorization_servers: [o],
        scopes_supported: scopes,
        bearer_methods_supported: ['header'],
      }
    ok(p === '/.well-known/oauth-authorization-server', 'not_found', 404)
    return {
      issuer: o,
      authorization_endpoint: o + '/authorize',
      token_endpoint: o + '/token',
      registration_endpoint: o + '/register',
      revocation_endpoint: o + '/revoke',
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
      scopes_supported: scopes,
    }
  }
  if (p === '/register') {
    ok(
      req.method === 'POST' &&
        Array.isArray(q.redirect_uris) &&
        q.redirect_uris.length > 0 &&
        q.redirect_uris.length <= 10 &&
        (q.token_endpoint_auth_method ?? 'none') === 'none',
    )
    limit('dcr' + ip, 20, 300000)
    const client_id = id('client'),
      redirect_uris = q.redirect_uris.map((s: any) => redirect(s))
    const scope = q.scope ? (role(q), q.scope) : scopes.join(' ')
    const c = {
      client_id,
      redirect_uris,
      scope,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    }
    S.clients.push({ ...c, origin: o, kind: 'dynamic', created_at: iso(), expires: clock() + 86400000 * 30 })
    activity('anonymous', 'registration', client_id)
    res.statusCode = 201
    return c
  }
  if (p === '/consent') {
    deny(s && req.method === 'POST')
    const t = S.tickets.find((t) => t.ref === q.ref && t.pending && t.expires > clock() && t.origin === o)
    const registered = t && client(t.client_id, o)
    deny(registered && ['deny', 'read', 'full'].includes(q.role))
    if (registered.kind === 'manual')
      deny(q.role === 'deny' || q.role === (registered.scope === scopes[1] ? 'full' : 'read'))
    deny(q.role !== 'full' || t.scope === scopes[1])
    const url = new URL(t.redirect_uri)
    url.searchParams.set('iss', o)
    url.searchParams.set('state', t.state)
    delete t.pending
    if (q.role === 'deny') {
      url.searchParams.set('error', 'access_denied')
      activity('owner', 'deny_consent')
    } else {
      const code = nonce()
      t.scope = q.role === 'full' ? scopes[1] : scopes[0]
      t.digest = hash(code)
      t.expires = clock() + 60000
      url.searchParams.set('code', code)
      activity('owner', 'consent', t.client_id, t.scope)
    }
    res.writeHead(303, { Location: url.href })
    res.end()
    return
  }
  fields(q, ['client_id'])
  const c = client(q.client_id, o)
  ok(c, 'invalid_client')
  if (p === '/authorize') {
    fields(q, ['redirect_uri', 'code_challenge', 'state', 'resource'])
    const scope = role(c.kind === 'manual' && q.scope === undefined ? { ...q, scope:c.scope } : q)
    ok(c.kind !== 'manual' || scope === c.scope, 'invalid_scope')
    ok(
      req.method === 'GET' &&
        q.response_type === 'code' &&
        q.resource === resource &&
        q.code_challenge_method === 'S256' &&
        /^[a-zA-Z0-9_-]{43}$/.test(q.code_challenge) &&
        c.redirect_uris.includes(q.redirect_uri) &&
        c.scope.split(' ').includes(scope),
    )
    const ref = nonce()
    S.tickets.push({
      pending: true,
      ref,
      scope,
      origin: o,
      resource,
      state: q.state,
      client_id: q.client_id,
      redirect_uri: q.redirect_uri,
      challenge: q.code_challenge,
      expires: clock() + 300000,
    })
    res.writeHead(303, { Location: '/?consent=' + ref })
    res.end()
    return
  }
  ok(req.method === 'POST')
  if (p === '/revoke') {
    fields(q, ['token'])
    const t = [...S.access, ...S.refresh].find((v) => v.digest === hash(q.token))
    const g = t && S.grants.find((v) => v.id === t.g && v.client_id === c.client_id)
    if (g) revoke(g)
    return {}
  }
  ok(p === '/token' && q.resource === resource)
  if (q.grant_type === 'authorization_code') {
    fields(q, ['code', 'code_verifier', 'redirect_uri'])
    const t = S.tickets.find((t) => t.digest === hash(q.code) && t.expires > clock())
    ok(
      t &&
        t.client_id === c.client_id &&
        t.resource === resource &&
        q.redirect_uri === t.redirect_uri &&
        /^[a-zA-Z0-9.~_-]{43,128}$/.test(q.code_verifier) &&
        hash(q.code_verifier) === t.challenge,
      'invalid_grant',
    )
    ok(!q.scope || q.scope === t.scope, 'invalid_scope')
    S.tickets = S.tickets.filter((x) => x !== t)
    const g = {
      id: id('crd'),
      name: c.name || new URL(t.redirect_uri).host,
      client_id: c.client_id,
      scope: t.scope,
      resource,
      created_at: iso(),
      expires: clock() + 86400000 * 90,
      revoked: false,
    }
    S.grants.push(g)
    activity(g.id, 'connect')
    return grant(g)
  }
  fields(q, ['refresh_token'])
  ok(q.grant_type === 'refresh_token', 'unsupported_grant_type')
  const t = S.refresh.find((t) => t.digest === hash(q.refresh_token) && t.expires > clock())
  const g =
    t &&
    S.grants.find(
      (g) =>
        g.id === t.g &&
        g.client_id === c.client_id &&
        !g.revoked &&
        g.resource === resource &&
        g.expires > clock(),
    )
  ok(g, 'invalid_grant')
  if (t.spent) {
    revoke(g)
    ok(false, 'invalid_grant')
  }
  ok(!q.scope || q.scope === g.scope, 'invalid_scope')
  t.spent = true
  return grant(g)
}
