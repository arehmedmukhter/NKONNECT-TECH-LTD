const express=require('express'),mongoose=require('mongoose'),bcrypt=require('bcryptjs'),jwt=require('jsonwebtoken'),crypto=require('crypto'),path=require('path');
const E=process.env,PORT=E.PORT||3000,PS=E.PAYSTACK_SECRET_KEY,APP=(E.APP_URL||'').replace(/\/$/,'');
const User=mongoose.model('User',new mongoose.Schema({name:String,username:{type:String,unique:true},phone:String,email:String,ref:String,pass:String,pin:String,balance:{type:Number,default:0},pinFails:{type:Number,default:0},lockUntil:{type:Date,default:null},banned:{type:Boolean,default:false}},{timestamps:true}));
const Tx=mongoose.model('Tx',new mongoose.Schema({user:{type:mongoose.Schema.Types.ObjectId,index:true},ref:{type:String,unique:true},desc:String,amount:Number,status:String,kind:String},{timestamps:true}));
const app=express();app.set('trust proxy',1);
// ---- Paystack webhook (raw body, signature checked) ----
app.post('/api/paystack/webhook',express.raw({type:'*/*'}),async(req,res)=>{
 const sig=crypto.createHmac('sha512',PS||'').update(req.body).digest('hex');
 if(sig!==req.headers['x-paystack-signature'])return res.sendStatus(401);
 try{const ev=JSON.parse(req.body);if(ev.event==='charge.success')await creditOnce(ev.data.reference,ev.data.amount/100)}catch(e){console.error(e);return res.sendStatus(500)} // 500 makes Paystack retry later
 res.sendStatus(200)});
app.use(express.json({limit:'50kb'}));
app.use('/api',(req,res,next)=>mongoose.connection.readyState===1?next():res.status(503).json({error:'Service not ready. Try again shortly.',nodb:!E.MONGODB_URI})); // nodb:true lets the app open in demo mode
// credit a pending funding tx once, only if the paid amount matches
async function creditOnce(reference,paid){
 const t=await Tx.findOneAndUpdate({ref:reference,status:'pending',amount:paid},{status:'success'});
 if(t)await User.updateOne({_id:t.user},{$inc:{balance:t.amount}});return !!t}
const sign=u=>jwt.sign({id:u._id},E.JWT_SECRET,{expiresIn:'30d'});
const pub=u=>({name:u.name,username:u.username,phone:u.phone,email:u.email,balance:u.balance,hasPin:!!u.pin});
const wrap=f=>(req,res)=>f(req,res).catch(e=>{console.error(e);res.status(500).json({error:'Server error'})});
async function auth(req,res,next){try{const p=jwt.verify((req.headers.authorization||'').slice(7),E.JWT_SECRET);req.u=await User.findById(p.id);if(!req.u||req.u.banned)throw 0;next()}catch(e){res.status(401).json({error:'Please sign in again'})}}
// ---- auth ----
app.post('/api/signup',wrap(async(req,res)=>{
 const b=req.body||{},username=String(b.username||'').trim().toLowerCase();
 if(!b.name||!/^[a-z0-9_]{3,20}$/.test(username))return res.status(400).json({error:'Username: 3-20 letters, numbers or _'});
 if(!/^0\d{10}$/.test(b.phone||''))return res.status(400).json({error:'Enter an 11-digit phone number'});
 if(!/^\S+@\S+\.\S+$/.test(b.email||''))return res.status(400).json({error:'Enter a valid email'});
 if(String(b.password||'').length<6)return res.status(400).json({error:'Password needs at least 6 characters'});
 if(await User.exists({username}))return res.status(409).json({error:'Username already taken'});
 const u=await User.create({name:b.name,username,phone:b.phone,email:b.email,ref:String(b.ref||'').toLowerCase(),pass:await bcrypt.hash(b.password,10)});
 res.json({token:sign(u),user:pub(u)})}));
app.post('/api/signin',wrap(async(req,res)=>{
 const u=await User.findOne({username:String(req.body.username||'').trim().toLowerCase()});
 if(!u||!(await bcrypt.compare(String(req.body.password||''),u.pass)))return res.status(401).json({error:'Wrong username or password'});
 if(u.banned)return res.status(403).json({error:'Account disabled. Contact support.'});
 res.json({token:sign(u),user:pub(u)})}));
app.get('/api/me',auth,(req,res)=>res.json({user:pub(req.u)}));
app.post('/api/pin',auth,wrap(async(req,res)=>{
 const {pin,oldPin}=req.body;if(!/^\d{4}$/.test(pin||''))return res.status(400).json({error:'PIN must be 4 digits'});
 if(req.u.pin&&!(await bcrypt.compare(String(oldPin||''),req.u.pin)))return res.status(401).json({error:'Old PIN is wrong'});
 req.u.pin=await bcrypt.hash(pin,10);await req.u.save();res.json({ok:true})}));
app.delete('/api/account',auth,wrap(async(req,res)=>{await User.deleteOne({_id:req.u._id});res.json({ok:true})}));
// ---- wallet funding ----
app.post('/api/fund/init',auth,wrap(async(req,res)=>{
 const amount=Math.floor(Number(req.body.amount));if(!(amount>=100&&amount<=500000))return res.status(400).json({error:'Amount must be ₦100 to ₦500,000'});
 const reference='NK'+Date.now()+crypto.randomBytes(4).toString('hex');
 const r=await fetch('https://api.paystack.co/transaction/initialize',{method:'POST',headers:{Authorization:'Bearer '+PS,'Content-Type':'application/json'},body:JSON.stringify({email:req.u.email,amount:amount*100,reference,callback_url:APP+'/'})});
 const j=await r.json();if(!j.status)return res.status(502).json({error:'Payment could not start'});
 await Tx.create({user:req.u._id,ref:reference,desc:'Wallet funding',amount,status:'pending',kind:'fund'});
 res.json({url:j.data.authorization_url})}));
app.get('/api/fund/verify',auth,wrap(async(req,res)=>{
 const ref=String(req.query.reference||'');const t=await Tx.findOne({ref,user:req.u._id});if(!t)return res.status(404).json({error:'Not found'});
 if(t.status==='pending'){const r=await fetch('https://api.paystack.co/transaction/verify/'+encodeURIComponent(ref),{headers:{Authorization:'Bearer '+PS}});const j=await r.json();
  if(j.status&&j.data.status==='success')await creditOnce(ref,j.data.amount/100)}
 const u=await User.findById(req.u._id);const t2=await Tx.findOne({ref});res.json({status:t2.status,user:pub(u)})}));
// ---- provider (VTpass). Swap this function to change provider ----
function lagosStamp(){const p=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Lagos',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).formatToParts(new Date()).map(x=>[x.type,x.value]));return p.year+p.month+p.day+p.hour+p.minute}
const P=require('./provider'),cache={};
// plans come from the provider; DATA_MARKUP_PERCENT adds your profit (default 0)
async function plans(net){const c=cache[net];if(c&&c.t>Date.now()-6e5)return c.p;
 const m=Number(E.DATA_MARKUP_PERCENT||0);
 const p=(await P.plans(net)).map(x=>({code:String(x.code),name:x.name,base:Number(x.base),price:Math.ceil(Number(x.base)*(1+m/100))})).filter(x=>x.code&&x.base>0);
 if(p.length)cache[net]={t:Date.now(),p};return p}
app.get('/api/data/plans',auth,wrap(async(req,res)=>{const n=req.query.network;if(!P.networks.includes(n))return res.status(400).json({error:'Unknown network'});
 let p=[];try{p=await plans(n)}catch(e){console.error(e)}
 if(!p.length)return res.status(502).json({error:'Plans unavailable. Try again.'});res.json({plans:p.map(({code,name,price})=>({code,name,price}))})}));
const provider=(service,d,reqId)=>service==='air'?P.airtime({...d,reqId}):P.data({...d,reqId});
// ---- purchases ----
app.post('/api/buy',auth,wrap(async(req,res)=>{
 const {service,pin,data:d={}}=req.body,u=req.u;
 if(u.lockUntil&&u.lockUntil>new Date())return res.status(429).json({error:'PIN locked. Try again later.'});
 if(!u.pin||!(await bcrypt.compare(String(pin||''),u.pin))){u.pinFails++;if(u.pinFails>=5){u.lockUntil=new Date(Date.now()+15*60000);u.pinFails=0}await u.save();return res.status(401).json({error:'Wrong PIN'})}
 u.pinFails=0;await u.save();
 if(service!=='air'&&service!=='data')return res.status(501).json({error:'This service is not connected yet'});
 if(!/^0\d{10}$/.test(d.phone||'')||!P.networks.includes(d.network))return res.status(400).json({error:'Check network and phone number'});
 let amount,desc,pd={...d};
 if(service==='air'){amount=Math.floor(Number(d.amount));if(!(amount>=50&&amount<=50000))return res.status(400).json({error:'Amount must be ₦50 to ₦50,000'});desc=`Airtime · ${d.network} · ${d.phone}`}
 else{const p=(await plans(d.network)).find(x=>x.code===d.plan);if(!p)return res.status(400).json({error:'Plan not available'});amount=p.price;desc=`Data · ${p.name} · ${d.phone}`;pd={...d,code:p.code,base:p.base}}
 const taken=await User.findOneAndUpdate({_id:u._id,balance:{$gte:amount}},{$inc:{balance:-amount}});
 if(!taken)return res.status(402).json({error:'Insufficient balance. Fund your wallet.'});
 const reqId=lagosStamp()+crypto.randomBytes(5).toString('hex');
 const t=await Tx.create({user:u._id,ref:reqId,desc,amount:-amount,status:'pending',kind:'sale'});
 let r;try{r=await provider(service,{...pd,amount},reqId)}catch(e){r={status:'pending'}}
 if(r.status==='success')await Tx.updateOne({_id:t._id},{status:'success'});
 else if(r.status==='failed'){await Tx.updateOne({_id:t._id},{status:'failed'});await User.updateOne({_id:u._id},{$inc:{balance:amount}})}
 const fresh=await User.findById(u._id);
 res.json({status:r.status,user:pub(fresh),message:r.status==='success'?'Successful':r.status==='pending'?'Processing. Check history shortly.':'Failed. Your money was returned.'})}));
app.get('/api/history',auth,wrap(async(req,res)=>res.json({tx:await Tx.find({user:req.u._id}).sort({createdAt:-1}).limit(50)})));
// ---- admin (ADMIN_USER / ADMIN_PASS set in Render env) ----
const h256=x=>crypto.createHash('sha256').update(String(x)).digest(),fails={};
app.post('/api/admin/login',(req,res)=>{
 const ip=req.ip,f=fails[ip]||{n:0,t:0};if(f.n>=5&&Date.now()-f.t<15*60000)return res.status(429).json({error:'Too many attempts. Wait 15 minutes.'});
 const ok=E.ADMIN_USER&&E.ADMIN_PASS&&crypto.timingSafeEqual(h256(req.body.username),h256(E.ADMIN_USER))&crypto.timingSafeEqual(h256(req.body.password),h256(E.ADMIN_PASS));
 if(!ok){fails[ip]={n:f.n+1,t:Date.now()};return res.status(401).json({error:'Wrong login'})}
 delete fails[ip];res.json({token:jwt.sign({admin:true},E.JWT_SECRET,{expiresIn:'12h'})})});
function adm(req,res,next){try{if(jwt.verify((req.headers.authorization||'').slice(7),E.JWT_SECRET).admin===true)return next()}catch(e){}res.status(401).json({error:'Sign in again'})}
const rx=q=>new RegExp(String(q||'').replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'i');
app.get('/api/admin/stats',adm,wrap(async(req,res)=>{
 const [u]=await User.aggregate([{$group:{_id:null,n:{$sum:1},bal:{$sum:'$balance'}}}]);
 const sum=async m=>((await Tx.aggregate([{$match:m},{$group:{_id:null,t:{$sum:'$amount'},n:{$sum:1}}}]))[0])||{t:0,n:0};
 const fund=await sum({kind:'fund',status:'success'}),sales=await sum({kind:'sale',status:'success'}),pending=await sum({kind:'sale',status:'pending'}),failed=await sum({kind:'sale',status:'failed'});
 res.json({users:u?u.n:0,walletTotal:u?u.bal:0,funded:fund.t,fundCount:fund.n,sales:-sales.t,salesCount:sales.n,pending:pending.n,failed:failed.n})}));
app.get('/api/admin/users',adm,wrap(async(req,res)=>{
 const q=req.query.q?{$or:[{username:rx(req.query.q)},{phone:rx(req.query.q)},{email:rx(req.query.q)},{name:rx(req.query.q)}]}:{};
 res.json({users:await User.find(q).select('name username phone email balance banned createdAt').sort({createdAt:-1}).limit(100)})}));
app.post('/api/admin/users/:id/adjust',adm,wrap(async(req,res)=>{
 const a=Math.trunc(Number(req.body.amount)),note=String(req.body.note||'').slice(0,80);
 if(!a||Math.abs(a)>1000000||!note)return res.status(400).json({error:'Enter amount and a note'});
 const u=await User.findOneAndUpdate(a<0?{_id:req.params.id,balance:{$gte:-a}}:{_id:req.params.id},{$inc:{balance:a}},{new:true});
 if(!u)return res.status(400).json({error:'User not found or balance too low'});
 await Tx.create({user:u._id,ref:'ADJ'+Date.now()+crypto.randomBytes(3).toString('hex'),desc:'Admin adjustment: '+note,amount:a,status:'success',kind:'adjust'});
 res.json({balance:u.balance})}));
app.post('/api/admin/users/:id/ban',adm,wrap(async(req,res)=>{await User.updateOne({_id:req.params.id},{banned:!!req.body.banned});res.json({ok:true})}));
app.get('/api/admin/tx',adm,wrap(async(req,res)=>{
 const q={};if(['pending','success','failed'].includes(req.query.status))q.status=req.query.status;
 const tx=await Tx.find(q).sort({createdAt:-1}).limit(100).lean();const us=await User.find({_id:{$in:tx.map(t=>t.user)}}).select('username').lean();const m=Object.fromEntries(us.map(x=>[String(x._id),x.username]));
 res.json({tx:tx.map(t=>({...t,username:m[String(t.user)]||'deleted'}))})}));
app.use(express.static(path.join(__dirname,'public')));
app.listen(PORT,()=>console.log('Running on',PORT));
function connectDb(){
 if(!E.MONGODB_URI){console.warn('MONGODB_URI is not set. Pages work but the API is off until you add it.');return}
 mongoose.connect(E.MONGODB_URI).then(()=>console.log('Database connected')).catch(e=>{console.error('Database error:',e.message);setTimeout(connectDb,10000)})}
connectDb();
