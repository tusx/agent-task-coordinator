import { z } from 'zod'
import { modelName, ok } from './validation.ts'

export const permissionModes = ['read_only','workspace_write','full_access','plan','accept_edits','default','dont_ask'] as const
export const approvalPolicies = ['untrusted','on_request','never'] as const
export const searchModes = ['disabled','cached','live'] as const
export const launchFields = {
  permission_mode: z.enum(permissionModes).optional(),
  approval_policy: z.enum(approvalPolicies).optional(),
  model: modelName.optional(),
  service_tier: z.enum(['standard','fast']).optional(),
  reasoning_effort: z.string().regex(/^[a-z][a-z0-9_-]{0,24}$/).optional(),
  network_access: z.boolean().optional(),
  web_search: z.enum(searchModes).optional(),
  custom_options: z.record(z.string().regex(/^[a-z][a-z0-9_-]{0,24}$/),
    z.string().regex(/^[a-z][a-z0-9_-]{0,24}$/)).optional(),
}
export const launchOptions = z.strictObject(launchFields)
export const keys = Object.keys(launchFields)
export function requestedOptions(q: any) {
  return launchOptions.parse(Object.fromEntries(keys.filter(k => Object.hasOwn(q,k)).map(k => [k,q[k]])))
}
const fullAccessRequirement =
  'Codex permission_mode=full_access removes the sandbox and requires explicit network_access=true. ' +
  'For network isolation, use permission_mode=workspace_write with network_access=false.'
const codexPermissions = ['read_only','workspace_write','full_access']
const claudePermissions = ['default','plan','accept_edits','dont_ask','full_access']
const claudeEfforts = ['low','medium','high','xhigh','max']

// Values mapped by the approved official adapter; a device must advertise the
// versioned capability before the coordinator offers the new launch path.
export function capabilities(p: any, installed: any = {}, overrides: any = {}) {
  const codex = p.kind === 'official_codex' && p.adapter === 'codex' && installed.codex_cli_options === true
  const claude = p.kind === 'official_claude' && p.adapter === 'claude' && installed.claude_stream === true
  const base = p.launch_defaults || {}
  const locked: Record<string,string> = {}
  if (p.model_policy === 'enforce')
    for (const key of ['model','service_tier','reasoning_effort'])
      if (base[key] !== undefined) locked[key] = base[key]
  return {
    model_policy: p.model_policy || 'default',
    locked,
    service_tiers: codex && installed.codex_service_tier === true ? ['standard','fast'] : [],
    permission_modes: codex ? codexPermissions : claude ? claudePermissions : [],
    approval_policies: codex ? [...approvalPolicies] : claude ? ['never'] : [],
    approval_relay: false,
    approval_limitation: 'No structured native approval relay. Terminal input only works when the CLI presents and reads a prompt. Ask worker questions through ATC.',
    models: p.models || [],
    model_selection: (p.models || []).length > 0 || codex || claude,
    model_validation: (p.models || []).length ? 'profile_allowlist_and_harness_validation' : codex || claude ? 'provider_validates_exact_model_at_launch' : 'profile_default_only',
    reasoning_efforts: codex ? ['low','medium','high','xhigh'] : claude ? claudeEfforts : [],
    reasoning_effort_validation: codex ? 'listed_options_provider_validates_at_launch' : 'listed_only',
    network_access: codex ? [false,true] : [],
    ...(codex ? { full_access_requirement: fullAccessRequirement,
      web_search_scope: 'Provider web_search is independent of sandbox network_access. Use web_search=disabled to prevent provider searches.' } : {}),
    web_search: codex ? [...searchModes] : [],
    plan_mode: p.plan_mode,
    resume: !!p.resume?.length,
    resume_option_changes: false,
    create_working_dir: installed.home_relative_mkdir === true,
    custom_options: p.option_choices ? Object.fromEntries(Object.entries(p.option_choices).map(([name,choices]) => [name,Object.keys(choices as object)])) : {},
    defaults: {
      ...(codex ? { permission_mode:'read_only', approval_policy:'never', network_access:false, web_search:'disabled' } :
        claude ? { permission_mode:'default', approval_policy:'never' } : {}),
      ...base, ...overrides, ...locked,
      ...(base.custom_options ? { custom_options:{...base.custom_options,...overrides.custom_options} } : {}),
    },
  }
}
export function effectiveOptions(p: any, offered: any, selection: any) {
  const selected = launchOptions.parse(selection || {})
  for (const [key,value] of Object.entries(offered.locked || {}))
    ok(selected[key] === undefined || selected[key] === value, 'unsupported_harness_option', 409,
      'Profile enforces ' + key + ' = ' + value)
  const options = { ...offered.defaults, ...selected }
  if (selected.custom_options)
    options.custom_options = {...offered.defaults.custom_options,...selected.custom_options}
  const listed = (name: string, values: any[]) => {
    if (options[name] !== undefined) ok(values.includes(options[name]), 'unsupported_harness_option', 409)
  }
  listed('service_tier', offered.service_tiers || [])
  listed('permission_mode', offered.permission_modes)
  listed('approval_policy', offered.approval_policies)
  listed('network_access', offered.network_access)
  listed('web_search', offered.web_search)
  if (options.model && (!offered.model_selection || offered.models.length))
    ok(offered.models.includes(options.model), 'unsupported_harness_model', 409)
  if (options.reasoning_effort)
    listed('reasoning_effort', offered.reasoning_efforts)
  if (p.adapter === 'codex' && options.permission_mode === 'full_access') {
    const inherited = selected.network_access === undefined && options.network_access === false
    ok(selected.network_access === true, 'unsupported_harness_combination', 409,
      (inherited ? 'Omitting network_access inherits false on this profile. ' : '') + fullAccessRequirement)
  }
  if (options.permission_mode === 'read_only' && options.network_access === true)
    ok(false, 'unsupported_harness_combination', 409)
  for (const [name,value] of Object.entries(options.custom_options || {}))
    ok(offered.custom_options[name]?.includes(value) && p.kind === 'custom', 'unsupported_harness_option', 409)
  return options
}
