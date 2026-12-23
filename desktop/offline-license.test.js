'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { importOfflineLicense, readOfflineLicense } = require('./offline-license');

function fixture() {
  const pair = crypto.generateKeyPairSync('ed25519');
  const publicKey = pair.publicKey.export({format:'der',type:'spki'}).toString('base64');
  const fingerprint = 'a'.repeat(64);
  const now = 1800000000000;
  const claims = {type:'license',product:'DTIT_REPAIR_AI',license_id:'offline-1',plan:'professional',
    features:['board_viewer','pdf_viewer'],device_fingerprint:fingerprint,
    issued_at:Math.floor(now/1000),expires_at:Math.floor((now+86400000)/1000),
    offline_grace_until:Math.floor((now+86400000)/1000)};
  const bytes=Buffer.from(JSON.stringify(claims));
  const token=bytes.toString('base64url')+'.'+crypto.sign(null,bytes,pair.privateKey).toString('base64url');
  return {publicKey,fingerprint,now,token};
}
test('reads plain token and DTIT offline envelope',()=>{const f=fixture();assert.equal(readOfflineLicense(f.token),f.token);assert.equal(readOfflineLicense(JSON.stringify({format:'DTIT-OFFLINE-LICENSE',version:1,token:f.token})),f.token);});
test('imports a valid offline license without network',()=>{const f=fixture();let saved='';const r=importOfflineLicense({input:JSON.stringify({format:'DTIT-OFFLINE-LICENSE',version:1,token:f.token}),publicKey:f.publicKey,fingerprint:f.fingerprint,now:f.now,saveToken:t=>{saved=t;return {status:'license_active'}}});assert.equal(r.status,'activated');assert.equal(saved,f.token);});
test('rejects wrong device',()=>{const f=fixture();assert.equal(importOfflineLicense({input:f.token,publicKey:f.publicKey,fingerprint:'b'.repeat(64),now:f.now,saveToken:()=>({status:'license_active'})}).status,'wrong_device');});
test('rejects tampered signature',()=>{const f=fixture();const [payload,signature]=f.token.split('.');const claims=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));claims.license_id='tampered-license';const tampered=Buffer.from(JSON.stringify(claims)).toString('base64url')+'.'+signature;assert.equal(importOfflineLicense({input:tampered,publicKey:f.publicKey,fingerprint:f.fingerprint,now:f.now,saveToken:()=>({status:'license_active'})}).status,'invalid_signature');});
test('rejects oversized or malformed files',()=>{assert.throws(()=>readOfflineLicense(Buffer.alloc(17000)));});
