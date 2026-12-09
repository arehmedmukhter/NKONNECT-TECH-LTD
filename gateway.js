// ============================================================
// PAYMENT GATEWAY LAYER (wallet funding). server.js only talks to this file.
// Pick with the GATEWAY env var: "monnify" (default) or "paystack".
// Each gateway offers:
//   init({amount,email,name,reference,redirect}) -> {url, gref}   gref = gateway's own reference
//   verify({ref,gref})   -> {paid:boolean, amount}                 asks the gateway directly
//   webhook(rawBody, headers) -> {reference, amount} | null        throws if the signature is wrong
// ============================================================
const crypto=require('crypto'),E=process.env;
const same=(a,b)=>{a=Buffer.from(String(a||''));b=Buffer.from(String(b||''));return a.length===b.length&&crypto.timingSafeEqual(a,b)};

// ---------- Monnify ----------
// Render env vars: MONNIFY_API_KEY, MONNIFY_SECRET_KEY, MONNIFY_CONTRACT_CODE, MONNIFY_BASE_URL
// Sandbox: https://sandbox.monnify.com (default). Live: https://api.monnify.com
const mbase=()=>(E.MONNIFY_BASE_URL||'https://sandbox.monnify.com').replace(/\/$/,'');
let mtok=null,mexp=0;
async function mToken(){
 if(mtok&&Date.now()<mexp)return mtok;
 const r=await fetch(mbase()+'/api/v1/auth/login',{method:'POST',headers:{Authorization:'Basic '+Buffer.from((E.MONNIFY_API_KEY||'')+':'+(E.MONNIFY_SECRET_KEY||'')).toString('base64')}});
 const j=await r.json().catch(()=>({}));
 if(!j.requestSuccessful||!j.responseBody)throw new Error('Monnify login failed');
 mtok=j.responseBody.accessToken;mexp=Date.now()+Math.max(60,Number(j.responseBody.expiresIn||3600)-120)*1000;return mtok}
const monnify={
 async init(o){
  const r=await fetch(mbase()+'/api/v1/merchant/transactions/init-transaction',{method:'POST',
   headers:{Authorization:'Bearer '+await mToken(),'Content-Type':'application/json'},
   body:JSON.stringify({amount:o.amount,customerName:o.name||'Customer',customerEmail:o.email,paymentReference:o.reference,paymentDescription:'Wallet funding',currencyCode:'NGN',contractCode:E.MONNIFY_CONTRACT_CODE,redirectUrl:o.redirect,paymentMethods:['CARD','ACCOUNT_TRANSFER']})});
  const j=await r.json().catch(()=>({}));
  if(!j.requestSuccessful||!j.responseBody||!j.responseBody.checkoutUrl)throw new Error('Monnify init failed: '+(j.responseMessage||r.status));
  return {url:j.responseBody.checkoutUrl,gref:j.responseBody.transactionReference}},
 async verify(t){
  const r=await fetch(mbase()+'/api/v2/transactions/'+encodeURIComponent(t.gref||''),{headers:{Authorization:'Bearer '+await mToken()}});
  const j=await r.json().catch(()=>({}));const b=j.responseBody||{};
  return {paid:!!j.requestSuccessful&&b.paymentStatus==='PAID',amount:Number(b.amountPaid)}},
 webhook(raw,h){
  const sig=crypto.createHmac('sha512',E.MONNIFY_SECRET_KEY||'').update(raw).digest('hex');
  if(!same(sig,h['monnify-signature']))throw new Error('bad signature');
  const ev=JSON.parse(raw),d=ev.eventData||{};
  if(ev.eventType==='SUCCESSFUL_TRANSACTION'&&d.paymentStatus==='PAID'&&d.paymentReference)return {reference:d.paymentReference,amount:Number(d.amountPaid)};
  return null}};

// ---------- Paystack ----------
// Render env var: PAYSTACK_SECRET_KEY
const PS=()=>E.PAYSTACK_SECRET_KEY||'';
const paystack={
 async init(o){
  const r=await fetch('https://api.paystack.co/transaction/initialize',{method:'POST',headers:{Authorization:'Bearer '+PS(),'Content-Type':'application/json'},body:JSON.stringify({email:o.email,amount:o.amount*100,reference:o.reference,callback_url:o.redirect})});
  const j=await r.json().catch(()=>({}));if(!j.status)throw new Error('Paystack init failed');
  return {url:j.data.authorization_url,gref:o.reference}},
 async verify(t){
  const r=await fetch('https://api.paystack.co/transaction/verify/'+encodeURIComponent(t.ref),{headers:{Authorization:'Bearer '+PS()}});
  const j=await r.json().catch(()=>({}));
  return {paid:!!j.status&&j.data.status==='success',amount:j.data?j.data.amount/100:0}},
 webhook(raw,h){
  const sig=crypto.createHmac('sha512',PS()).update(raw).digest('hex');
  if(!same(sig,h['x-paystack-signature']))throw new Error('bad signature');
  const ev=JSON.parse(raw);
  return ev.event==='charge.success'?{reference:ev.data.reference,amount:ev.data.amount/100}:null}};

module.exports=(E.GATEWAY||'monnify').toLowerCase()==='paystack'?paystack:monnify;
