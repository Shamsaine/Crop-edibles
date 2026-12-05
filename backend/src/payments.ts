import { pool, transaction, config, type DB } from './db.js';
import { HttpError } from './auth.js';
import { orders } from './views.js';

// Flutterwave answered, but has no record of the transaction (for example, the buyer never opened checkout).
export class GatewayNotFound extends HttpError { constructor(){ super(502,'Flutterwave has no record of this transaction yet.'); } }
async function gateway(path:string,body?:unknown) {
 if(!config.flutterwaveSecretKey) throw new HttpError(503,'Flutterwave is not configured. Choose pay on delivery.');
 let response:Response;
 try { response=await fetch(`https://api.flutterwave.com/v3${path}`,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${config.flutterwaveSecretKey}`,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)}); }
 catch { throw new HttpError(502,'Flutterwave could not be reached. Your order is saved; retry from your orders.'); }
 let payload:any;try{payload=await response.json();}catch{throw new HttpError(502,'Flutterwave returned an unreadable response. Try again from your orders.');}
 if([400,404].includes(response.status) && payload?.status==='error') throw new GatewayNotFound();
 if(!response.ok || payload.status!=='success') throw new HttpError(502,'Flutterwave has not confirmed this transaction. Retry verification from your orders.');
 return payload.data;
}
const expiredCheckout='This online checkout has expired. Its items are being released; place a new order to buy them.';
export async function initializePayment(orderId:string,email:string) {
 // Read and validate without holding a database connection while Flutterwave responds.
 const {rows}=await pool.query('SELECT p.*,o.payment_status,o.status order_status,p.created_at<now()-make_interval(mins=>$2) expired FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.order_id=$1',[orderId,config.paymentExpiryMinutes]);
 const payment=rows[0];
 if(!payment)throw new HttpError(404,'Payment not found.');
 if(payment.provider!=='flutterwave')throw new HttpError(409,'This payment requires manual review. Contact support.');
 if(payment.payment_status==='Paid')return {order:(await orders('o.id=$1',[orderId]))[0]};
 if(payment.order_status==='Cancelled' || payment.payment_status!=='Pending')throw new HttpError(409,'This order cannot accept payment.');
 if(payment.expired)throw new HttpError(409,expiredCheckout);
 if(payment.authorization_url)return {order:(await orders('o.id=$1',[orderId]))[0],authorizationUrl:payment.authorization_url};
 const data=await gateway('/payments',{customer:{email},amount:(Number(payment.amount_minor)/100).toFixed(2),currency:'NGN',tx_ref:payment.reference,redirect_url:`${config.appUrl}/?paymentReference=${encodeURIComponent(payment.reference)}`,meta:{orderId,paymentId:payment.id},customizations:{title:'The Edible Shop'}});
 let checkout:URL;try{checkout=new URL(data.link);}catch{throw new HttpError(502,'Flutterwave returned an invalid checkout URL.');}
 const allowedHosts=['checkout.flutterwave.com',...(config.flutterwaveSecretKey.startsWith('FLWSECK_TEST')?['checkout-v2.dev-flutterwave.com']:[])];
 if(checkout.protocol!=='https:'||!allowedHosts.includes(checkout.hostname)||checkout.port||checkout.username||checkout.password)throw new HttpError(502,'Flutterwave returned an invalid checkout URL.');
 // Re-check under lock: another request, a cancellation or the expiry job may have acted meanwhile.
 const outcome=await transaction(async db=>{
  const {rows}=await db.query('SELECT p.id,p.authorization_url,o.payment_status,o.status order_status,p.created_at<now()-make_interval(mins=>$2) expired FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.order_id=$1 FOR UPDATE OF o,p',[orderId,config.paymentExpiryMinutes]);
  const latest=rows[0];
  if(latest.payment_status==='Paid')return {order:(await orders('o.id=$1',[orderId],db))[0],unused:true};
  if(latest.order_status==='Cancelled'||latest.payment_status!=='Pending'||latest.expired)return {error:latest.expired?expiredCheckout:'This order cannot accept payment.',unused:true};
  if(latest.authorization_url)return {order:(await orders('o.id=$1',[orderId],db))[0],authorizationUrl:latest.authorization_url as string,unused:true};
  await db.query('UPDATE payments SET authorization_url=$2,last_error=NULL WHERE id=$1',[latest.id,checkout.href]);
  return {order:(await orders('o.id=$1',[orderId],db))[0],authorizationUrl:checkout.href,unused:false};
 });
 // Close a link we created but did not store, so it cannot take an untracked payment.
 if(outcome.unused)await disableCheckout(checkout.href).catch(()=>{});
 if(outcome.error)throw new HttpError(409,outcome.error);
 return {order:outcome.order,...(outcome.authorizationUrl?{authorizationUrl:outcome.authorizationUrl}:{})};
}
export async function changePaymentMethod(orderId:string,buyerId:string) {
 return transaction(async db=>{
  const {rows}=await db.query('SELECT o.*,p.authorization_url,p.provider,p.id payment_id FROM orders o LEFT JOIN payments p ON p.order_id=o.id WHERE o.id=$1 AND o.buyer_id=$2 FOR UPDATE OF o',[orderId,buyerId]);
  const order=rows[0];if(!order)throw new HttpError(404,'Order not found.');
  if(order.payment_method==='cod'&&order.payment_status==='Unpaid'&&order.status==='Confirmed')return {order:(await orders('o.id=$1',[orderId],db))[0]};
  if(order.payment_method!=='flutterwave'||order.provider!=='flutterwave'||order.payment_status!=='Pending'||order.status!=='Awaiting Payment')throw new HttpError(409,'Only an unpaid order awaiting payment can change payment method.');
  // Disabling the hosted link must succeed before the order can become payable in cash.
  if(order.authorization_url)await disableCheckout(order.authorization_url);
  await db.query("UPDATE payments SET status='Failed',authorization_url=NULL,last_error='Buyer switched to pay on delivery; any subsequent online payment requires review.' WHERE id=$1",[order.payment_id]);
  await db.query("UPDATE orders SET payment_method='cod',payment_status='Unpaid',status='Confirmed',updated_at=now() WHERE id=$1",[orderId]);
  await db.query("UPDATE order_items SET status='Confirmed' WHERE order_id=$1 AND status='Awaiting Payment'",[orderId]);
  return {order:(await orders('o.id=$1',[orderId],db))[0]};
 });
}
export async function disableCheckout(link:string) {
 if(await gateway('/payments/link/disable',{link})!==true)throw new HttpError(502,'Could not close the existing checkout. Please try again.');
}
export async function releaseStock(db:DB,orderId:string) {
 const {rows}=await db.query('SELECT product_id,quantity FROM order_items WHERE order_id=$1 ORDER BY product_id',[orderId]);
 for(const row of rows) await db.query('UPDATE products SET stock=stock+$2,updated_at=now() WHERE id=$1',[row.product_id,row.quantity]);
}
export async function applyPayment(data:any) {
 if(!data || typeof data.tx_ref!=='string'||!Number.isSafeInteger(Number(data.id))||Number(data.id)<=0)throw new HttpError(400,'Invalid payment reference.');
 return transaction(async db=>{
  const {rows}=await db.query("SELECT p.*,o.status order_status,o.payment_status,o.payment_method FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.reference=$1 AND p.provider='flutterwave' FOR UPDATE OF o,p",[data.tx_ref]);
  const payment=rows[0];
  if(!payment)return null; // A valid webhook for another application is ignored.
  const amount=String(data.amount);
  if(!/^\d+(?:\.\d{1,2})?$/.test(amount))throw new HttpError(400,'Invalid payment amount.');
  const [whole,fraction='']=amount.split('.');const minor=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  if(!Number.isSafeInteger(minor)||minor!==Number(payment.amount_minor)||data.currency!==payment.currency)throw new HttpError(400,'Payment amount or currency does not match this order.');
  if(payment.provider_transaction_id&&payment.provider_transaction_id!==String(data.id)&&payment.payment_status==='Paid')throw new HttpError(409,'Another successful transaction already paid this order. Contact support.');
  await db.query('UPDATE payments SET checked_at=now() WHERE id=$1',[payment.id]);
  if(data.status==='successful') {
   if(payment.payment_method==='cod'){
    await db.query("UPDATE payments SET status='Needs Review',provider_transaction_id=$2,paid_at=now(),last_error='Online payment arrived after switching to pay on delivery; review before collecting cash or arrange a refund.' WHERE id=$1",[payment.id,String(data.id)]);
    await db.query("UPDATE orders SET payment_status='Needs Review',updated_at=now() WHERE id=$1",[payment.order_id]);
    return payment.order_id;
   }
   if(payment.payment_status==='Paid' || payment.payment_status==='Needs Review')return payment.order_id;
   if(payment.order_status==='Cancelled'){
    await db.query("UPDATE payments SET status='Needs Review',provider_transaction_id=$2,paid_at=now(),last_error='Payment arrived after cancellation; contact buyer and arrange a manual refund or fulfillment.' WHERE id=$1",[payment.id,String(data.id)]);
    await db.query("UPDATE orders SET payment_status='Needs Review',updated_at=now() WHERE id=$1",[payment.order_id]);
   } else {
    await db.query("UPDATE payments SET status='Paid',provider_transaction_id=$2,paid_at=now(),last_error=NULL WHERE id=$1",[payment.id,String(data.id)]);
    await db.query("UPDATE orders SET payment_status='Paid',status='Confirmed',updated_at=now() WHERE id=$1",[payment.order_id]);
    await db.query("UPDATE order_items SET status='Confirmed' WHERE order_id=$1 AND status='Awaiting Payment'",[payment.order_id]);
   }
  } else if(data.status==='reversed' && payment.payment_status==='Paid') {
   await db.query("UPDATE payments SET status='Needs Review',last_error='Provider reports a reversal after successful payment; investigate before further fulfillment.' WHERE id=$1",[payment.id]);
   await db.query("UPDATE orders SET payment_status='Needs Review',updated_at=now() WHERE id=$1",[payment.order_id]);
  } else if(data.status==='failed'&&payment.payment_status==='Pending') {
   // A failed attempt on a hosted checkout can be retried with the same reference.
   await db.query("UPDATE payments SET last_error='Payment attempt failed; retry the secure checkout or contact support.' WHERE id=$1",[payment.id]);
  } else if(['cancelled','reversed'].includes(data.status) && payment.payment_status==='Pending') {
   await releaseStock(db,payment.order_id);
   await db.query("UPDATE payments SET status='Failed',last_error=$2 WHERE id=$1",[payment.id,`Provider status: ${data.status}`]);
   await db.query("UPDATE orders SET status='Cancelled',payment_status='Failed',updated_at=now() WHERE id=$1",[payment.order_id]);
   await db.query("UPDATE order_items SET status='Cancelled' WHERE order_id=$1",[payment.order_id]);
  }
  return payment.order_id;
 });
}
export async function verifyPayment(reference:string) {
 const stored=await pool.query('SELECT provider FROM payments WHERE reference=$1',[reference]);
 if(stored.rows[0]?.provider!=='flutterwave')throw new HttpError(409,'This payment requires manual review. Contact support.');
 const data=await gateway(`/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`);
 if(data?.tx_ref!==reference)throw new HttpError(502,'Flutterwave returned a different transaction reference.');
 return applyPayment(data);
}
export async function verifyWebhookPayment(transactionId:unknown,reference:unknown) {
 if(!Number.isSafeInteger(Number(transactionId))||Number(transactionId)<=0||typeof reference!=='string')throw new HttpError(400,'Invalid transaction notification.');
 const stored=await pool.query("SELECT 1 FROM payments WHERE reference=$1 AND provider='flutterwave'",[reference]);
 if(!stored.rowCount)return null;
 const data=await gateway(`/transactions/${encodeURIComponent(String(transactionId))}/verify`);
 if(String(data?.id)!==String(transactionId)||data?.tx_ref!==reference)throw new HttpError(400,'Transaction notification does not match the verified payment.');
 return applyPayment(data);
}
// Cancels an online order that stayed unpaid past the expiry window and returns its stock.
export async function expirePayment(reference:string) {
 const {rows}=await pool.query("SELECT p.id,p.authorization_url FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.reference=$1 AND p.provider='flutterwave' AND p.status='Pending' AND o.payment_status='Pending' AND o.status='Awaiting Payment' AND p.created_at<now()-make_interval(mins=>$2)",[reference,config.paymentExpiryMinutes]);
 const payment=rows[0];if(!payment)return false;
 await pool.query('UPDATE payments SET checked_at=now() WHERE id=$1',[payment.id]);
 // 1. Close the hosted checkout so no new payment can start. initializePayment will not reopen an expired order.
 if(payment.authorization_url){
  await disableCheckout(payment.authorization_url);
  await pool.query('UPDATE payments SET authorization_url=NULL WHERE id=$1 AND authorization_url=$2',[payment.id,payment.authorization_url]);
 }
 // 2. Make sure no payment already went through.
 let data:any=null;
 try {data=await gateway(`/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`);}
 catch(error){if(!(error instanceof GatewayNotFound))throw error;}
 if(data){
  if(data.tx_ref!==reference)throw new HttpError(502,'Flutterwave returned a different transaction reference.');
  await applyPayment(data);
  // A transfer still in progress gets up to a day before it is treated as abandoned.
  if(data.status==='pending'){
   const age=await pool.query("SELECT created_at>now()-interval '24 hours' recent FROM payments WHERE id=$1",[payment.id]);
   if(age.rows[0].recent)return false;
  }
 }
 // 3. Cancel and restock only if the order is still unpaid and nobody reopened checkout.
 return transaction(async db=>{
  const {rows}=await db.query("SELECT p.status,p.authorization_url,o.payment_status,o.status order_status FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.id=$1 FOR UPDATE OF o,p",[payment.id]);
  const latest=rows[0];
  if(latest.status!=='Pending'||latest.payment_status!=='Pending'||latest.order_status!=='Awaiting Payment'||latest.authorization_url)return false;
  const {rows:[order]}=await db.query('SELECT order_id FROM payments WHERE id=$1',[payment.id]);
  await releaseStock(db,order.order_id);
  await db.query("UPDATE orders SET status='Cancelled',payment_status='Cancelled',updated_at=now() WHERE id=$1",[order.order_id]);
  await db.query("UPDATE order_items SET status='Cancelled' WHERE order_id=$1",[order.order_id]);
  await db.query("UPDATE payments SET status='Failed',last_error=$2 WHERE id=$1",[payment.id,`Checkout expired unpaid after ${config.paymentExpiryMinutes} minutes; order cancelled and stock released. A later payment will be flagged for review.`]);
  return true;
 });
}
let reconciling=false;
export async function reconcilePayments() {
 if(!config.flutterwaveSecretKey || reconciling)return;
 reconciling=true;
 try {
  const stale=await pool.query("SELECT p.reference FROM payments p JOIN orders o ON o.id=p.order_id WHERE p.provider='flutterwave' AND p.status='Pending' AND o.status='Awaiting Payment' AND p.created_at<now()-make_interval(mins=>$1) AND (p.checked_at IS NULL OR p.checked_at<now()-interval '5 minutes') ORDER BY p.created_at LIMIT 20",[config.paymentExpiryMinutes]);
  for(const row of stale.rows){
   try {await expirePayment(row.reference);}
   catch {await pool.query("UPDATE payments SET checked_at=now(),last_error='Expiry check could not reach Flutterwave; it will be retried and stock stays reserved until then.' WHERE reference=$1",[row.reference]);}
  }
  const {rows}=await pool.query("SELECT reference FROM payments WHERE provider='flutterwave' AND status='Pending' AND created_at<now()-interval '5 minutes' AND (checked_at IS NULL OR checked_at<now()-interval '5 minutes') ORDER BY created_at LIMIT 20");
  for(const row of rows){
   try {await verifyPayment(row.reference);}
   catch(error) {
    const note=error instanceof GatewayNotFound?`No payment attempt yet; the order is cancelled if still unpaid ${config.paymentExpiryMinutes} minutes after checkout.`:'Verification unavailable; it will be retried.';
    await pool.query('UPDATE payments SET checked_at=now(),last_error=$2 WHERE reference=$1',[row.reference,note]);
   }
  }
 } finally {reconciling=false;}
}
