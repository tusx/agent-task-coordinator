import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atc-harness-options-'))
process.env.ATC_DATA=path.join(dir,'data')
process.env.ATC_BACKUPS=path.join(dir,'backups')
try {
 const {capabilities,effectiveOptions,requestedOptions}=await import('../coordinator/harness-options.ts')
 const codex={kind:'official_codex',adapter:'codex',models:['model-name'],plan_mode:'emulated',resume:['resume']}
 const claude={kind:'official_claude',adapter:'claude',models:[],plan_mode:'native'}
 const custom={kind:'custom',adapter:'custom',models:['approved'],option_choices:{output:{short:['--short']}}}
 const c=capabilities(codex,{codex_cli_options:true,home_relative_mkdir:true})
 assert.equal(c.defaults.permission_mode,'read_only')
 assert.equal(c.create_working_dir,true)
 assert.equal(c.model_validation,'profile_allowlist_and_harness_validation')
 assert.equal(effectiveOptions(codex,c,{model:'model-name',permission_mode:'workspace_write'}).model,'model-name')
 assert.equal(c.defaults.network_access,false)
 const full={permission_mode:'full_access'}
 const conflict={code:'unsupported_harness_combination',status:409,message:/permission_mode=full_access.*network_access=true/}
 assert.throws(()=>effectiveOptions(codex,c,full),conflict)
 assert.throws(()=>effectiveOptions(codex,c,{...full,network_access:false}),conflict)
 const enabled=capabilities(codex,{codex_cli_options:true},{permission_mode:'workspace_write',network_access:true})
 assert.throws(()=>effectiveOptions(codex,enabled,full),conflict)
 assert.throws(()=>effectiveOptions(codex,c,{permission_mode:'read_only',network_access:true}),
   {code:'unsupported_harness_combination',message:'unsupported_harness_combination'})
 const cc=capabilities(claude,{claude_stream:true})
 assert.equal(effectiveOptions(claude,cc,full).permission_mode,'full_access')
 assert(!('full_access_requirement' in cc))
 assert(!('full_access_requirement' in capabilities(codex)))
 assert.equal(effectiveOptions(codex,c,{permission_mode:'full_access',network_access:true}).permission_mode,'full_access')
 assert.throws(()=>effectiveOptions(codex,capabilities(codex),{permission_mode:'workspace_write'}),{code:'unsupported_harness_option'})
 assert.throws(()=>effectiveOptions(claude,capabilities(claude,{claude_stream:true}),{approval_policy:'on_request'}),{code:'unsupported_harness_option'})
 assert.equal(effectiveOptions(claude,capabilities(claude,{claude_stream:true}),{permission_mode:'accept_edits',reasoning_effort:'high'}).reasoning_effort,'high')
 assert.throws(()=>effectiveOptions(custom,capabilities(custom),{custom_options:{output:'untrusted'}}),{code:'unsupported_harness_option'})
 assert.deepEqual(effectiveOptions(custom,capabilities(custom),{model:'approved',custom_options:{output:'short'}}),{model:'approved',custom_options:{output:'short'}})
 assert.throws(()=>effectiveOptions(custom,capabilities(custom),{model:'unknown'}),{code:'unsupported_harness_model'})
 assert.throws(()=>requestedOptions({network_access:'false'}))
 console.log('PASS structured capability, defaults, validation, model and owner-defined choice checks')
} finally {fs.rmSync(dir,{recursive:true,force:true})}
