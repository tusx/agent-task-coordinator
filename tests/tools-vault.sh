#!/bin/bash
# Runs only against a disposable, network-disabled container and synthetic database.
set -eu
tmp=$(mktemp -d)
name=atc-vault-test-${tmp##*.}
mkdir -p "$tmp"/{vault,db}
trap 'rm -rf -- "$tmp"' EXIT
cid=$(podman run -d --rm --pull=never --network none --name "$name" --read-only --cap-drop=all --userns keep-id --user "$(id -u):$(id -g)" -v "$tmp/vault:/run/atc-tools" -v "$tmp/db:/vault" "${ATC_VAULT_IMAGE:-localhost/atc-vault:$(cat VERSION)}")
trap 'podman stop -t 2 "$cid" >/dev/null || true; rm -rf -- "$tmp"' EXIT
for _ in {1..30};do if [[ -S $tmp/vault/vault.sock ]];then break;fi;sleep .2;done
export ATC_TOOLS_RUN="$tmp" ATC_DATA="$tmp/data" ATC_BACKUPS="$tmp/backups"

node --experimental-strip-types --input-type=module - <<'JS'
import {vaultAction as v} from './coordinator/integrations.ts'
import assert from 'node:assert/strict'
const master=crypto.randomUUID()
const {id}=await v({op:'create',master})
const entry=await v({op:'add',id,master,label:'Test',login:'demo',password:crypto.randomUUID(),totp:'JBSWY3DPEHPK3PXP'})
assert.equal(entry.totp,1)
const {data}=await v({op:'export',id})
assert.equal((await v({op:'list'})).databases.length,1)
await assert.rejects(v({op:'import',data,master:'wrong'}))
const other=await v({op:'import',data,master})
assert.equal(other.entries,1)
assert.equal((await v({op:'inspect',master,id:other.id})).totp,1)
await v({op:'remove',id})
console.log('PASS isolated KDBX create, add password and TOTP, export, reject wrong password, reimport and remove')
JS
