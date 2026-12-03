// ============================================================
// PROVIDER LAYER. server.js only talks to this file.
// Pick the provider with the PROVIDER env var: "vtpass" (default) or "custom".
// Every provider must offer the same three functions and return the same shapes:
//   plans(network)  -> [{code, name, base}]        base = price you pay the provider (naira)
//   airtime({network, phone, amount, reqId})  -> {status}
//   data({network, phone, code, base, reqId}) -> {status}
//   status is 'success' | 'pending' | 'failed'. 'failed' refunds the user, 'pending' does not.
// ============================================================
const E=process.env;
const networks=['MTN','Airtel','Glo','9mobile'];

// ---------- VTpass (ready to use) ----------
const VT={air:{MTN:'mtn',Airtel:'airtel',Glo:'glo','9mobile':'etisalat'},data:{MTN:'mtn-data',Airtel:'airtel-data',Glo:'glo-data','9mobile':'etisalat-data'}};
const vbase=()=>E.VTPASS_BASE||'https://sandbox.vtpass.com',vh=()=>({'api-key':E.VTPASS_API_KEY,'secret-key':E.VTPASS_SECRET_KEY});
function vtResult(j){const s=j.content&&j.content.transactions&&j.content.transactions.status;
 if(j.code==='000'&&s==='delivered')return {status:'success'};
 if(s==='pending'||s==='initiated')return {status:'pending'};return {status:'failed'}}
async function vtPay(body){const r=await fetch(vbase()+'/api/pay',{method:'POST',headers:{...vh(),'Content-Type':'application/json'},body:JSON.stringify(body)});return vtResult(await r.json())}
const vtpass={
 async plans(n){const r=await fetch(vbase()+'/api/service-variations?serviceID='+VT.data[n],{headers:vh()});const j=await r.json();
  return ((j.content&&(j.content.variations||j.content.varations))||[]).map(x=>({code:x.variation_code,name:x.name,base:Number(x.variation_amount)}))},
 airtime:d=>vtPay({request_id:d.reqId,serviceID:VT.air[d.network],amount:d.amount,phone:d.phone}),
 data:d=>vtPay({request_id:d.reqId,serviceID:VT.data[d.network],billersCode:d.phone,variation_code:d.code,amount:d.base,phone:d.phone})};

// ---------- CUSTOM provider (Legitdataway, Bilalsadasub, or any other) ----------
// Fill in the parts marked FILL IN using that provider's API documentation.
// Render env vars used here: CUSTOM_BASE_URL, CUSTOM_TOKEN
const NET_ID={MTN:'1',Airtel:'2',Glo:'3','9mobile':'4'}; // FILL IN: the provider's network IDs
async function call(path,method,body){
 if(!E.CUSTOM_BASE_URL||!E.CUSTOM_TOKEN)throw new Error('Custom provider is not configured');
 const r=await fetch(E.CUSTOM_BASE_URL.replace(/\/$/,'')+path,{method,
  headers:{'Content-Type':'application/json',Authorization:'Token '+E.CUSTOM_TOKEN}, // FILL IN: auth header style
  body:body?JSON.stringify(body):undefined});
 return r.json()}
const custom={
 async plans(n){
  const j=await call('/data/plans?network='+NET_ID[n],'GET'); // FILL IN: plans endpoint
  return (j.data||[]).map(x=>({code:x.id,name:x.plan+' '+x.validity,base:Number(x.amount)})) // FILL IN: field names
 },
 async airtime(d){
  const j=await call('/airtime','POST',{network:NET_ID[d.network],phone:d.phone,amount:d.amount,reference:d.reqId}); // FILL IN: endpoint and body
  return mapStatus(j)},
 async data(d){
  const j=await call('/data','POST',{network:NET_ID[d.network],plan:d.code,phone:d.phone,reference:d.reqId}); // FILL IN: endpoint and body
  return mapStatus(j)}};
function mapStatus(j){ // FILL IN: how this provider says success, pending or failed
 const s=String(j.status||'').toLowerCase();
 if(s==='success'||s==='successful'||s==='delivered')return {status:'success'};
 if(s==='pending'||s==='processing')return {status:'pending'};
 return {status:'failed'}}

module.exports={networks,...(E.PROVIDER==='custom'?custom:vtpass)};
